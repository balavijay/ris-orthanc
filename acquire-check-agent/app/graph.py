"""3-Agent Parallel LangGraph StateGraph for Acquire & Check orchestration (Project 5)."""

from __future__ import annotations

import logging
import operator
import sqlite3
from datetime import datetime, timezone
from typing import Annotated, Any, TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from app.config import (
    CHECKPOINT_DB_PATH,
    detect_llm_mode,
    get_openai_model,
)
from app.llm import (
    invoke_dose_llm,
    invoke_protocol_llm,
    invoke_qc_llm,
)
from app.models import (
    normalize_acquisition_input,
    parse_dose_value,
)
from app.protocols import (
    IONIZING_MODALITIES,
    PROTOCOL_LIBRARY,
    check_scanner_compatibility,
    get_protocol_by_id,
    match_protocol,
)

logger = logging.getLogger(__name__)


def _merge_llm_mode(left: str, right: str) -> str:
    if left == "rules_fallback" or right == "rules_fallback":
        return "rules_fallback"
    return right or left


class AcquireCheckState(TypedDict, total=False):
    thread_id: str
    record_id: str
    accession_number: str
    raw_record: dict[str, Any]
    record: dict[str, Any]
    prior_studies: list[dict[str, Any]]
    llm_mode: Annotated[str, _merge_llm_mode]
    llm_model: str
    protocol_support: dict[str, Any]
    acquisition_qc: dict[str, Any]
    dose_stewardship: dict[str, Any]
    handoffs: dict[str, Any]
    ready_for_reading: bool
    status: str
    decision_record: dict[str, Any] | None
    audit_trace: Annotated[list[dict[str, Any]], operator.add]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _merge_unique(existing: list[str], extra: list[str], max_extra: int | None = None) -> list[str]:
    merged = list(existing)
    seen = {item.strip().lower() for item in merged if isinstance(item, str) and item.strip()}
    added = 0
    for item in extra:
        if max_extra is not None and added >= max_extra:
            break
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if cleaned and cleaned.lower() not in seen:
            merged.append(cleaned)
            seen.add(cleaned.lower())
            added += 1
    return merged


def _has_contrast_allergy(allergy_status: str) -> bool:
    val = (allergy_status or "").strip().lower()
    if not val:
        return False
    benign = {"none", "nkda", "no known allergies", "no known drug allergies", "nka", "no", "negative"}
    if val in benign:
        return False
    return True


def _compute_protocol_support(
    record: dict[str, Any],
    llm_mode: str,
    llm_model: str,
) -> tuple[dict[str, Any], str, str]:
    """Run Agent 1 (Protocol Support) logic deterministically + optional OpenAI enrichment."""
    modality = (record.get("modality") or "CT").upper()
    body_part = record.get("body_part") or ""
    indication = record.get("clinical_indication") or ""
    description = record.get("procedure_description") or ""
    contrast_planned = record.get("contrast_planned")
    requested_pid = record.get("protocol_used") or None

    primary, alternative, reason = match_protocol(
        modality=modality,
        body_part=body_part,
        indication=indication,
        description=description,
        contrast=contrast_planned,
        requested_protocol_id=requested_pid,
    )

    patient_adjustments: list[str] = []
    radiologist_approval_required = False

    # Contrast allergy check
    allergy_status = record.get("allergy_status") or ""
    has_allergy = _has_contrast_allergy(allergy_status)
    wants_contrast = bool(contrast_planned) or bool(primary.get("contrast_required"))
    if has_allergy and wants_contrast:
        patient_adjustments.append(
            f"Contrast allergy ({allergy_status}): consider non-contrast alternative or premedication; radiologist approval required."
        )
        radiologist_approval_required = True
        if modality == "CT" and primary["protocol_id"] == "CT-CHEST-PE-v2":
            non_contrast_alt = get_protocol_by_id("CT-CHEST-LD-v1")
            if non_contrast_alt:
                alternative = non_contrast_alt

    # Renal function (eGFR) check
    egfr = record.get("egfr")
    if egfr is not None and wants_contrast:
        if egfr < 30:
            patient_adjustments.append(
                f"Critical low eGFR ({egfr}): avoid iodinated/gadolinium contrast; switch to non-contrast or obtain radiologist clearance."
            )
            radiologist_approval_required = True
        elif egfr < 45:
            patient_adjustments.append(
                f"Borderline low eGFR ({egfr}): pre/post-hydration and reduced contrast or non-contrast protocol; radiologist approval required."
            )
            radiologist_approval_required = True

    # Implants / devices check
    implants = record.get("implants") or []
    if implants:
        implants_txt = ", ".join(implants)
        if modality == "MR":
            patient_adjustments.append(
                f"MR-conditional implant/device ({implants_txt}): verify 1.5T/SAR safety limits; radiologist approval required."
            )
            radiologist_approval_required = True
        else:
            patient_adjustments.append(
                f"Implant/device noted ({implants_txt}): verify positioning and artifact mitigation."
            )

    # Pregnancy check
    if record.get("pregnant"):
        if modality in IONIZING_MODALITIES:
            patient_adjustments.append(
                f"Pregnancy alert with ionizing modality ({modality}): evaluate non-ionizing US/MR alternative; radiologist approval required."
            )
            radiologist_approval_required = True
            non_ionizing_alt = get_protocol_by_id("US-ABD-COMP-v1")
            if modality == "CT" and "head" in (body_part + " " + indication).lower():
                non_ionizing_alt = get_protocol_by_id("MR-BRAIN-STROKE-v3")
            elif "pelv" in (body_part + " " + indication).lower():
                non_ionizing_alt = get_protocol_by_id("US-PELV-v1")
            if non_ionizing_alt:
                alternative = non_ionizing_alt
        else:
            patient_adjustments.append("Pregnant patient: non-ionizing modality confirmed safe.")

    # Pediatric check
    if record.get("pediatric"):
        age_txt = f"{record['age']}y" if record.get("age") is not None else "pediatric"
        if modality in {"CT", "MR", "PT"}:
            patient_adjustments.append(
                f"Pediatric protocol ({age_txt}): apply weight-based low-dose/pediatric parameters; radiologist approval required."
            )
            radiologist_approval_required = True
        else:
            patient_adjustments.append(f"Pediatric patient ({age_txt}): use pediatric exposure chart.")

    # Weight adjustment
    weight_kg = record.get("weight_kg")
    if weight_kg is not None:
        if weight_kg >= 120:
            patient_adjustments.append(
                f"High body weight ({weight_kg} kg): adjust kVp/mAs and confirm gantry/table weight capacity."
            )
        elif weight_kg < 40:
            patient_adjustments.append(
                f"Low body weight ({weight_kg} kg): apply weight-based dose and contrast volume reduction."
            )

    # Claustrophobia for MR
    if record.get("claustrophobia") and modality == "MR":
        patient_adjustments.append(
            "Claustrophobia noted: prefer wide-bore 1.5T scanner and confirm anxiolytic/sedation readiness."
        )

    scanner_compatible, scanner_note = check_scanner_compatibility(
        record.get("station_ae"), modality, primary
    )

    active_mode = llm_mode
    mode_tag = "[rules_fallback]"
    det_approval_req = radiologist_approval_required

    if llm_mode == "openai":
        catalog_summary = [
            {
                "protocol_id": p["protocol_id"],
                "name": p["name"],
                "modality": p["modality"],
                "body_part": p["body_part"],
                "contrast_required": p["contrast_required"],
            }
            for p in PROTOCOL_LIBRARY
            if p["modality"] == primary["modality"] or p["protocol_id"] == (alternative or {}).get("protocol_id")
        ]
        baseline_payload = {
            "recommended_protocol_id": primary["protocol_id"],
            "alternative_protocol_id": alternative["protocol_id"] if alternative else None,
            "patient_adjustments": patient_adjustments,
            "scanner_compatible": scanner_compatible,
            "radiologist_approval_required": det_approval_req,
            "reason": reason,
        }
        llm_out = invoke_protocol_llm(record, baseline_payload, catalog_summary)
        if llm_out is not None:
            if llm_out.recommended_protocol_id:
                cand = get_protocol_by_id(llm_out.recommended_protocol_id)
                if cand is not None and cand["modality"] == primary["modality"]:
                    primary = cand
                    scanner_compatible, scanner_note = check_scanner_compatibility(
                        record.get("station_ae"), modality, primary
                    )
            if llm_out.alternative_protocol_id:
                alt_cand = get_protocol_by_id(llm_out.alternative_protocol_id)
                if alt_cand is not None and alt_cand["protocol_id"] != primary["protocol_id"]:
                    alternative = alt_cand
            patient_adjustments = _merge_unique(
                patient_adjustments, llm_out.additional_adjustments, max_extra=2
            )
            # Hard safety guardrail: never let LLM clear deterministic radiologist approval requirement
            radiologist_approval_required = det_approval_req or bool(
                llm_out.radiologist_approval_required
            )
            if llm_out.reason and llm_out.reason.strip():
                reason = llm_out.reason.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    approval_status = "pending" if radiologist_approval_required else "not_required"
    protocol_support = {
        "recommended_protocol_id": primary["protocol_id"],
        "recommended_protocol_name": primary["name"],
        "alternative_protocol_id": alternative["protocol_id"] if alternative else None,
        "alternative_protocol_name": alternative["name"] if alternative else None,
        "reason": reason,
        "patient_adjustments": patient_adjustments,
        "scanner_compatible": scanner_compatible,
        "scanner_note": scanner_note,
        "radiologist_approval_required": radiologist_approval_required,
        "approval_status": approval_status,
        "expected_series_count": primary["expected_series_count"],
        "expected_min_images": primary["expected_min_images"],
        "contrast_required": primary["contrast_required"],
    }
    return protocol_support, active_mode, mode_tag


def protocol_support_node(state: AcquireCheckState) -> dict[str, Any]:
    """Agent 1: Recommend protocol, adjust for patient factors, and check scanner compatibility."""
    record = state["record"]
    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()

    protocol_support, active_mode, mode_tag = _compute_protocol_support(
        record, llm_mode, llm_model
    )

    return {
        "protocol_support": protocol_support,
        "llm_mode": active_mode,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Protocol Support Agent",
                "action": "protocol_recommended",
                "details": (
                    f"{mode_tag} Recommended {protocol_support['recommended_protocol_id']} "
                    f"({protocol_support['recommended_protocol_name']}); "
                    f"radiologist_approval_required={protocol_support['radiologist_approval_required']}; "
                    f"adjustments={len(protocol_support['patient_adjustments'])}."
                ),
                "actor": "protocol_support",
            }
        ],
    }


def _escalate_qc(current: str, target: str) -> str:
    rank = {"PASS": 0, "WARN": 1, "FAIL": 2}
    return target if rank.get(target, 0) > rank.get(current, 0) else current


def acquisition_qc_node(state: AcquireCheckState) -> dict[str, Any]:
    """Agent 2: Check completeness, DICOM header consistency, motion/artifacts, and scanner faults."""
    record = state["record"]
    protocol_support = state["protocol_support"]
    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()

    expected_series = int(protocol_support.get("expected_series_count") or 2)
    expected_min_images = int(protocol_support.get("expected_min_images") or 20)
    mpps_status = (record.get("mpps_status") or "COMPLETED").upper()

    actual_series = record.get("series_count")
    if actual_series is None:
        actual_series = 0 if mpps_status == "DISCONTINUED" else expected_series

    actual_images = record.get("actual_images")
    if actual_images is None:
        actual_images = 0 if mpps_status == "DISCONTINUED" else expected_min_images

    result = "PASS"
    completeness_ok = True
    header_consistency_ok = True
    issues: list[str] = []
    repeat_requested = False
    repeat_reason: str | None = None
    scanner_fault_suspected = bool(record.get("scanner_fault_suspected"))

    # 1. MPPS & Completeness rules
    if mpps_status == "DISCONTINUED":
        result = _escalate_qc(result, "FAIL")
        completeness_ok = False
        repeat_requested = True
        issues.append("MPPS status is DISCONTINUED: acquisition terminated prematurely.")
        repeat_reason = "Incomplete acquisition (MPPS DISCONTINUED)"

    if actual_images < expected_min_images:
        completeness_ok = False
        if actual_images == 0 or actual_images < expected_min_images * 0.5:
            result = _escalate_qc(result, "FAIL")
            repeat_requested = True
            issues.append(
                f"Severely low image count ({actual_images} acquired vs {expected_min_images} expected minimum)."
            )
            if not repeat_reason:
                repeat_reason = f"Incomplete coverage ({actual_images}/{expected_min_images} images)"
        else:
            result = _escalate_qc(result, "WARN")
            issues.append(
                f"Image count below protocol minimum ({actual_images} acquired vs {expected_min_images} expected)."
            )

    if actual_series < expected_series:
        completeness_ok = False
        result = _escalate_qc(result, "WARN")
        issues.append(
            f"Missing series ({actual_series} acquired vs {expected_series} expected)."
        )

    # 2. Header / UID / AE consistency
    if record.get("header_mismatch"):
        header_consistency_ok = False
        result = _escalate_qc(result, "FAIL")
        repeat_requested = True
        issues.append("DICOM header mismatch flagged against order demographics.")
        if not repeat_reason:
            repeat_reason = "DICOM header mismatch"

    if record.get("header_mrn") and record.get("mrn") and str(record["header_mrn"]).strip() != record["mrn"]:
        header_consistency_ok = False
        result = _escalate_qc(result, "FAIL")
        repeat_requested = True
        issues.append(f"Header MRN ({record['header_mrn']}) does not match order MRN ({record['mrn']}).")
        if not repeat_reason:
            repeat_reason = "MRN header mismatch"

    if (
        record.get("header_accession")
        and record.get("accession_number")
        and str(record["header_accession"]).strip() != record["accession_number"]
    ):
        header_consistency_ok = False
        result = _escalate_qc(result, "FAIL")
        repeat_requested = True
        issues.append(
            f"Header Accession ({record['header_accession']}) mismatches order ({record['accession_number']})."
        )
        if not repeat_reason:
            repeat_reason = "Accession header mismatch"

    if (
        record.get("header_study_uid")
        and record.get("study_instance_uid")
        and str(record["header_study_uid"]).strip() != record["study_instance_uid"]
    ):
        header_consistency_ok = False
        result = _escalate_qc(result, "FAIL")
        issues.append("Study Instance UID header mismatch detected.")

    if (
        record.get("header_modality")
        and record.get("modality")
        and str(record["header_modality"]).strip().upper() != record["modality"].upper()
    ):
        header_consistency_ok = False
        result = _escalate_qc(result, "FAIL")
        issues.append(
            f"Header modality ({record['header_modality']}) does not match order modality ({record['modality']})."
        )

    if protocol_support.get("scanner_compatible") is False:
        result = _escalate_qc(result, "WARN")
        issues.append(protocol_support.get("scanner_note") or "Scanner AE compatibility warning.")

    # 3. Tech notes: motion, artifact, contrast timing, Stage 2->6 scanner faults
    tech_notes = (record.get("tech_notes") or "").strip()
    notes_l = tech_notes.lower()
    if notes_l:
        severe_markers = (
            "severe motion",
            "non-diagnostic",
            "nondiagnostic",
            "failed bolus",
            "contrast extravasation",
            "wrong laterality",
            "wrong side",
            "clipped anatomy",
            "repeat needed",
            "repeat required",
            "unusable",
        )
        warn_markers = (
            "motion",
            "artifact",
            "artefact",
            "ring",
            "streak",
            "suboptimal",
            "bolus timing",
            "noise",
            "noisy",
            "blur",
        )
        fault_markers = (
            "scanner fault",
            "tube",
            "detector",
            "calibration",
            "ring artifact",
            "ring artefact",
            "coil failure",
            "gradient",
            "repeated artifact",
            "repeated artefact",
            "equipment fault",
            "gantry",
            "hardware error",
        )
        if any(m in notes_l for m in severe_markers):
            result = _escalate_qc(result, "FAIL")
            repeat_requested = True
            issues.append(f"Technologist QC note indicates non-diagnostic acquisition: {tech_notes}")
            if not repeat_reason:
                repeat_reason = tech_notes
        elif any(m in notes_l for m in warn_markers):
            result = _escalate_qc(result, "WARN")
            issues.append(f"Technologist QC note: {tech_notes}")

        if any(m in notes_l for m in fault_markers):
            scanner_fault_suspected = True
            result = _escalate_qc(result, "WARN")
            if not any("scanner" in i.lower() or "artifact" in i.lower() or "artefact" in i.lower() for i in issues):
                issues.append(f"Potential scanner hardware/calibration issue noted: {tech_notes}")

    if result == "PASS":
        qc_notes_for_reader = (
            f"QC PASS: {actual_series}/{expected_series} series and {actual_images} images verified; "
            f"headers consistent ({protocol_support['recommended_protocol_id']})."
        )
    else:
        qc_notes_for_reader = (
            f"QC {result}: {'; '.join(issues[:2])}"
            + (f" Repeat recommended ({repeat_reason})." if repeat_requested and repeat_reason else "")
        )

    active_mode = llm_mode
    mode_tag = "[rules_fallback]"
    det_result = result
    det_repeat = repeat_requested
    det_fault = scanner_fault_suspected

    if llm_mode == "openai":
        baseline_qc = {
            "result": det_result,
            "completeness_ok": completeness_ok,
            "header_consistency_ok": header_consistency_ok,
            "issues": issues,
            "repeat_requested": det_repeat,
            "repeat_reason": repeat_reason,
            "scanner_fault_suspected": det_fault,
            "qc_notes_for_reader": qc_notes_for_reader,
        }
        llm_out = invoke_qc_llm(record, protocol_support, baseline_qc)
        if llm_out is not None:
            # Hard safety guardrail: never let OpenAI downgrade FAIL -> WARN/PASS or WARN -> PASS
            result = _escalate_qc(det_result, llm_out.result)
            issues = _merge_unique(issues, llm_out.additional_issues, max_extra=2)
            repeat_requested = det_repeat or bool(llm_out.repeat_requested)
            if repeat_requested and not repeat_reason:
                repeat_reason = (llm_out.repeat_reason or "").strip() or "Repeat recommended by QC Agent"
            scanner_fault_suspected = det_fault or bool(llm_out.scanner_fault_suspected)
            if llm_out.qc_notes_for_reader and llm_out.qc_notes_for_reader.strip():
                qc_notes_for_reader = llm_out.qc_notes_for_reader.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    acquisition_qc = {
        "result": result,
        "expected_series_count": expected_series,
        "actual_series_count": int(actual_series),
        "expected_min_images": expected_min_images,
        "actual_images": int(actual_images),
        "completeness_ok": completeness_ok,
        "header_consistency_ok": header_consistency_ok,
        "issues": issues,
        "repeat_requested": repeat_requested,
        "repeat_reason": repeat_reason,
        "scanner_fault_suspected": scanner_fault_suspected,
        "qc_notes_for_reader": qc_notes_for_reader,
    }

    return {
        "acquisition_qc": acquisition_qc,
        "llm_mode": active_mode,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Acquisition QC Agent",
                "action": f"qc_{result.lower()}",
                "details": (
                    f"{mode_tag} QC={result}, series={actual_series}/{expected_series}, "
                    f"images={actual_images}/{expected_min_images}, repeat={repeat_requested}, "
                    f"scanner_fault={scanner_fault_suspected}."
                ),
                "actor": "acquisition_qc",
            }
        ],
    }


def dose_stewardship_node(state: AcquireCheckState) -> dict[str, Any]:
    """Agent 3: Compare radiation dose vs DRLs, track cumulative DLP, pregnancy/pediatric & contrast."""
    record = state["record"]
    protocol_support = state["protocol_support"]
    prior_studies = state.get("prior_studies") or record.get("prior_studies") or []
    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()

    modality = (record.get("modality") or "CT").upper()
    proto = get_protocol_by_id(protocol_support.get("recommended_protocol_id"))
    ionizing = bool(proto["ionizing"]) if proto else (modality in IONIZING_MODALITIES)

    ctdivol_mgy = record.get("ctdivol_mgy")
    dlp_mgycm = record.get("dlp_mgycm")
    dap_gycm2 = record.get("dap_gycm2")

    drl_ctdivol = proto.get("drl_ctdivol_mgy") if proto else None
    drl_dlp = record.get("drl_dlp_override") or (proto.get("drl_dlp_mgycm") if proto else None)
    drl_dap = proto.get("drl_dap_gycm2") if proto else None

    # Compute percent of DRL across available metrics
    ratios: list[float] = []
    if dlp_mgycm is not None and drl_dlp:
        ratios.append((dlp_mgycm / drl_dlp) * 100.0)
    if ctdivol_mgy is not None and drl_ctdivol:
        ratios.append((ctdivol_mgy / drl_ctdivol) * 100.0)
    if dap_gycm2 is not None and drl_dap:
        ratios.append((dap_gycm2 / drl_dap) * 100.0)
    percent_of_drl = round(max(ratios), 1) if ratios else None

    # Sum cumulative DLP across prior studies + current study
    prior_dlp_sum = 0.0
    has_any_dlp = dlp_mgycm is not None
    for prior in prior_studies:
        if not isinstance(prior, dict):
            continue
        prior_dose = prior.get("dose") if isinstance(prior.get("dose"), dict) else {}
        p_dlp = parse_dose_value(
            prior.get("dlp_mgycm")
            if prior.get("dlp_mgycm") is not None
            else prior_dose.get("dlp_mgycm")
            if prior_dose.get("dlp_mgycm") is not None
            else prior.get("dose_text")
        )
        if p_dlp is not None:
            prior_dlp_sum += p_dlp
            has_any_dlp = True

    cumulative_dlp = (
        round(prior_dlp_sum + (dlp_mgycm or 0.0), 1) if has_any_dlp else None
    )

    alert = False
    alert_reasons: list[str] = []

    if percent_of_drl is not None and percent_of_drl > 100.0:
        alert = True
        alert_reasons.append(
            f"Exposure exceeds Diagnostic Reference Level ({percent_of_drl:.1f}% of DRL)."
        )

    if cumulative_dlp is not None and cumulative_dlp >= 2000.0:
        alert = True
        alert_reasons.append(
            f"Cumulative DLP ({cumulative_dlp:.1f} mGy·cm) meets or exceeds 2000 mGy·cm threshold."
        )

    if record.get("pregnant") and ionizing:
        alert = True
        alert_reasons.append(
            f"Pregnancy exposure alert: ionizing modality ({modality}) performed on pregnant patient."
        )

    if record.get("pediatric") and ionizing:
        high_peds = (
            (percent_of_drl is not None and percent_of_drl > 80.0)
            or (dlp_mgycm is not None and dlp_mgycm > 250.0)
            or (ctdivol_mgy is not None and ctdivol_mgy > 8.0)
        )
        if high_peds:
            alert = True
            alert_reasons.append(
                f"Pediatric high radiation exposure alert for {modality} (DLP={dlp_mgycm}, CTDIvol={ctdivol_mgy})."
            )

    # Contrast tracking
    contrast_used = bool(record.get("contrast_used"))
    if not contrast_used:
        contrast_status = "not_applicable"
    elif record.get("contrast_reaction"):
        contrast_status = "adverse_reaction"
        alert = True
        alert_reasons.append("Adverse contrast reaction documented during acquisition.")
    elif record.get("egfr") is not None and record["egfr"] < 45:
        contrast_status = "caution_low_egfr"
    elif _has_contrast_allergy(record.get("allergy_status") or ""):
        contrast_status = "premed_required"
    else:
        contrast_status = "administered_ok"

    summary = (
        f"Modality {modality} ({'ionizing' if ionizing else 'non-ionizing'}): "
        + (f"{percent_of_drl:.1f}% of DRL" if percent_of_drl is not None else "no DRL threshold exceeded")
        + (f", cumulative DLP {cumulative_dlp:.1f} mGy·cm" if cumulative_dlp is not None else "")
        + (f". ALERT: {'; '.join(alert_reasons)}" if alert else ". Within stewardship limits.")
    )

    active_mode = llm_mode
    mode_tag = "[rules_fallback]"
    det_alert = alert

    if llm_mode == "openai":
        baseline_dose = {
            "modality": modality,
            "ionizing": ionizing,
            "ctdivol_mgy": ctdivol_mgy,
            "dlp_mgycm": dlp_mgycm,
            "dap_gycm2": dap_gycm2,
            "drl_dlp_mgycm": drl_dlp,
            "percent_of_drl": percent_of_drl,
            "cumulative_dlp_mgycm": cumulative_dlp,
            "contrast_used": contrast_used,
            "contrast_status": contrast_status,
            "alert": det_alert,
            "alert_reasons": alert_reasons,
            "summary": summary,
        }
        llm_out = invoke_dose_llm(record, protocol_support, baseline_dose)
        if llm_out is not None:
            # Hard safety guardrail: never let OpenAI suppress a deterministic dose alert
            alert = det_alert or bool(llm_out.alert)
            alert_reasons = _merge_unique(
                alert_reasons, llm_out.additional_alert_reasons, max_extra=2
            )
            if llm_out.summary and llm_out.summary.strip():
                summary = llm_out.summary.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    alert_reason = "; ".join(alert_reasons) if alert_reasons else None
    dose_stewardship = {
        "modality": modality,
        "ionizing": ionizing,
        "ctdivol_mgy": ctdivol_mgy,
        "dlp_mgycm": dlp_mgycm,
        "dap_gycm2": dap_gycm2,
        "drl_ctdivol_mgy": drl_ctdivol,
        "drl_dlp_mgycm": drl_dlp,
        "drl_dap_gycm2": drl_dap,
        "percent_of_drl": percent_of_drl,
        "cumulative_dlp_mgycm": cumulative_dlp,
        "contrast_used": contrast_used,
        "contrast_status": contrast_status,
        "alert": alert,
        "alert_reasons": alert_reasons,
        "alert_reason": alert_reason,
        "review_required": alert,
        "summary": summary,
    }

    return {
        "dose_stewardship": dose_stewardship,
        "llm_mode": active_mode,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Dose Stewardship Agent",
                "action": "dose_alert" if alert else "dose_ok",
                "details": (
                    f"{mode_tag} {summary}"
                ),
                "actor": "dose_stewardship",
            }
        ],
    }


def _build_handoffs(
    record: dict[str, Any],
    protocol_support: dict[str, Any],
    acquisition_qc: dict[str, Any],
    dose_stewardship: dict[str, Any],
    ready_for_reading: bool,
) -> dict[str, Any]:
    scanner_fault = bool(acquisition_qc.get("scanner_fault_suspected"))
    fault_details = None
    if scanner_fault:
        fault_issues = [
            i for i in (acquisition_qc.get("issues") or [])
            if any(k in i.lower() for k in ("scanner", "artifact", "artefact", "fault", "tube", "detector", "calibration"))
        ]
        fault_details = "; ".join(fault_issues) if fault_issues else (record.get("tech_notes") or "Repeated scanner artifact suspected")

    return {
        "stage3_reading": {
            "ready_for_reading": ready_for_reading,
            "protocol_used": record.get("protocol_used") or protocol_support.get("recommended_protocol_id"),
            "protocol_name": protocol_support.get("recommended_protocol_name"),
            "series_count": acquisition_qc.get("actual_series_count", 0),
            "qc_result": acquisition_qc.get("result", "PASS"),
            "qc_notes": acquisition_qc.get("qc_notes_for_reader", ""),
            "dose_alert": bool(dose_stewardship.get("alert")),
        },
        "stage6_equipment": {
            "scanner_fault_suspected": scanner_fault,
            "station_ae": record.get("station_ae") or "",
            "fault_details": fault_details,
            "repeated_artifacts": scanner_fault,
        },
    }


def human_signoff_node(state: AcquireCheckState) -> dict[str, Any]:
    """Pause workflow via LangGraph interrupt() for Technologist / Radiologist decision."""
    payload = {
        "thread_id": state.get("thread_id"),
        "record_id": state.get("record_id"),
        "accession_number": state.get("accession_number"),
        "protocol_support": state.get("protocol_support"),
        "acquisition_qc": state.get("acquisition_qc"),
        "dose_stewardship": state.get("dose_stewardship"),
    }
    decision_input = interrupt(payload)

    decision = str(decision_input.get("decision") or "sign_off").strip().lower()
    actor = str(decision_input.get("actor") or "technologist").strip()
    actor_role = str(decision_input.get("actor_role") or "TECHNOLOGIST").strip().upper()
    notes = decision_input.get("notes")

    protocol_support = dict(state.get("protocol_support") or {})
    acquisition_qc = dict(state.get("acquisition_qc") or {})
    dose_stewardship = dict(state.get("dose_stewardship") or {})
    record = state.get("record") or {}

    if decision == "approve_protocol":
        protocol_support["approval_status"] = "approved"
        final_status = "PENDING_SIGNOFF"
        ready_for_reading = False
        action = "protocol_approved"
        details = f"{actor} ({actor_role}) approved protocol {protocol_support.get('recommended_protocol_id')}."
    elif decision == "request_repeat":
        final_status = "REPEAT_REQUESTED"
        ready_for_reading = False
        acquisition_qc["repeat_requested"] = True
        if notes and not acquisition_qc.get("repeat_reason"):
            acquisition_qc["repeat_reason"] = notes
        action = "repeat_requested"
        details = f"{actor} ({actor_role}) requested repeat acquisition -> REPEAT_REQUESTED."
    elif decision == "escalate":
        final_status = "ESCALATED"
        ready_for_reading = False
        action = "acquisition_escalated"
        details = f"{actor} ({actor_role}) escalated acquisition -> ESCALATED."
    else:
        final_status = "SIGNED_OFF"
        ready_for_reading = True
        action = "qc_signed_off"
        details = f"{actor} ({actor_role}) signed off acquisition -> SIGNED_OFF (released to Stage 3 reading)."

    if notes:
        details += f" Notes: {notes}"

    decided_at = _utc_now_iso()
    decision_record = {
        "decision": decision,
        "actor": actor,
        "actor_role": actor_role,
        "notes": notes,
        "decided_at": decided_at,
        "ready_for_reading": ready_for_reading,
    }
    handoffs = _build_handoffs(
        record, protocol_support, acquisition_qc, dose_stewardship, ready_for_reading
    )

    return {
        "protocol_support": protocol_support,
        "acquisition_qc": acquisition_qc,
        "handoffs": handoffs,
        "ready_for_reading": ready_for_reading,
        "status": final_status,
        "decision_record": decision_record,
        "audit_trace": [
            {
                "timestamp": decided_at,
                "agent": "Human Signoff Gate",
                "action": action,
                "details": details,
                "actor": actor,
            }
        ],
    }


def _route_after_signoff(state: AcquireCheckState) -> str:
    # Keep thread open at human_signoff interrupt if only protocol approval occurred
    if state.get("status") == "PENDING_SIGNOFF":
        return "human_signoff"
    return "end"


def create_sqlite_checkpointer(
    db_path: str | None = None,
) -> tuple[SqliteSaver, sqlite3.Connection]:
    """Create and initialize a thread-safe SqliteSaver checkpointer."""
    path_str = db_path or str(CHECKPOINT_DB_PATH)
    if path_str != ":memory:":
        from pathlib import Path

        Path(path_str).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path_str, check_same_thread=False)
    saver = SqliteSaver(conn)
    saver.setup()
    return saver, conn


def build_acquire_check_graph(checkpointer: SqliteSaver | None = None):
    """Build and compile the parallelized 3-agent + human signoff LangGraph StateGraph."""
    builder = StateGraph(AcquireCheckState)
    builder.add_node("protocol_support", protocol_support_node)
    builder.add_node("acquisition_qc", acquisition_qc_node)
    builder.add_node("dose_stewardship", dose_stewardship_node)
    builder.add_node("human_signoff", human_signoff_node)

    builder.add_edge(START, "protocol_support")
    builder.add_edge("protocol_support", "acquisition_qc")
    builder.add_edge("protocol_support", "dose_stewardship")
    builder.add_edge("acquisition_qc", "human_signoff")
    builder.add_edge("dose_stewardship", "human_signoff")
    builder.add_conditional_edges(
        "human_signoff",
        _route_after_signoff,
        {"human_signoff": "human_signoff", "end": END},
    )

    return builder.compile(checkpointer=checkpointer)


class AcquireCheckWorkflowService:
    """Wrapper managing the compiled LangGraph workflow and SQLite checkpointer."""

    def __init__(self, db_path: str | None = None) -> None:
        self.checkpointer, self.conn = create_sqlite_checkpointer(db_path)
        self.graph = build_acquire_check_graph(self.checkpointer)
        self._ensure_metadata_table()

    def _ensure_metadata_table(self) -> None:
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS acquisition_status_index (
                thread_id TEXT PRIMARY KEY,
                record_id TEXT NOT NULL,
                accession_number TEXT NOT NULL,
                status TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        self.conn.commit()

    def _upsert_status(
        self,
        thread_id: str,
        record_id: str,
        accession_number: str,
        status: str,
    ) -> None:
        self.conn.execute(
            """
            INSERT INTO acquisition_status_index (thread_id, record_id, accession_number, status, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(thread_id) DO UPDATE SET
                status = excluded.status,
                updated_at = excluded.updated_at
            """,
            (thread_id, record_id, accession_number, status, _utc_now_iso()),
        )
        self.conn.commit()

    def pending_signoffs_count(self) -> int:
        row = self.conn.execute(
            "SELECT COUNT(*) FROM acquisition_status_index WHERE status = 'PENDING_SIGNOFF'"
        ).fetchone()
        return int(row[0]) if row else 0

    def recommend_protocol(
        self,
        raw_record: dict[str, Any],
        prior_studies: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Fast pre-scan Protocol Support recommendation without starting a full QC graph."""
        norm = normalize_acquisition_input(raw_record)
        if prior_studies:
            norm["prior_studies"] = list(prior_studies)
        llm_mode = detect_llm_mode()
        llm_model = get_openai_model()

        protocol_support, active_mode, mode_tag = _compute_protocol_support(
            norm, llm_mode, llm_model
        )
        audit_trace = [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Acquire & Check Orchestrator",
                "action": "protocol_check_started",
                "details": f"Started pre-scan protocol check ({llm_mode}:{llm_model}) for {norm['accession_number']} ({norm['modality']}).",
                "actor": "system",
            },
            {
                "timestamp": _utc_now_iso(),
                "agent": "Protocol Support Agent",
                "action": "protocol_recommended",
                "details": (
                    f"{mode_tag} Recommended {protocol_support['recommended_protocol_id']} "
                    f"({protocol_support['recommended_protocol_name']}); "
                    f"radiologist_approval_required={protocol_support['radiologist_approval_required']}."
                ),
                "actor": "protocol_support",
            },
        ]
        return {
            "record_id": norm["record_id"],
            "accession_number": norm["accession_number"],
            "status": "PROTOCOL_ONLY",
            "llm_mode": active_mode,
            "llm_model": llm_model,
            "protocol_support": protocol_support,
            "audit_trace": audit_trace,
        }

    def evaluate(
        self,
        raw_record: dict[str, Any],
        prior_studies: list[dict[str, Any]] | None = None,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        """Execute full 3-agent parallel Stage 2 Acquire & Check graph and pause at human_signoff."""
        norm = normalize_acquisition_input(raw_record)
        merged_priors = list(prior_studies or norm.get("prior_studies") or [])
        norm["prior_studies"] = merged_priors

        record_id = norm["record_id"]
        accession_number = norm["accession_number"]
        tid = thread_id or f"ac-{record_id}-{int(datetime.now(timezone.utc).timestamp() * 1000)}"
        llm_mode = detect_llm_mode()
        llm_model = get_openai_model()

        initial_state: AcquireCheckState = {
            "thread_id": tid,
            "record_id": record_id,
            "accession_number": accession_number,
            "raw_record": raw_record,
            "record": norm,
            "prior_studies": merged_priors,
            "llm_mode": llm_mode,
            "llm_model": llm_model,
            "status": "PENDING_SIGNOFF",
            "ready_for_reading": False,
            "audit_trace": [
                {
                    "timestamp": _utc_now_iso(),
                    "agent": "Acquire & Check Orchestrator",
                    "action": "workflow_started",
                    "details": f"Started 3-agent parallel LangGraph pipeline ({llm_mode}:{llm_model}) for {accession_number} ({norm['modality']}).",
                    "actor": "system",
                }
            ],
        }

        config = {"configurable": {"thread_id": tid}}
        result = self.graph.invoke(initial_state, config=config)
        self._upsert_status(tid, record_id, accession_number, "PENDING_SIGNOFF")

        protocol_support = result["protocol_support"]
        acquisition_qc = result["acquisition_qc"]
        dose_stewardship = result["dose_stewardship"]
        handoffs = _build_handoffs(
            norm, protocol_support, acquisition_qc, dose_stewardship, ready_for_reading=False
        )

        return {
            "thread_id": tid,
            "record_id": record_id,
            "accession_number": accession_number,
            "status": result.get("status", "PENDING_SIGNOFF"),
            "llm_mode": result.get("llm_mode", llm_mode),
            "llm_model": result.get("llm_model", llm_model),
            "protocol_support": protocol_support,
            "acquisition_qc": acquisition_qc,
            "dose_stewardship": dose_stewardship,
            "handoffs": handoffs,
            "ready_for_reading": False,
            "decision_record": None,
            "audit_trace": result.get("audit_trace", []),
        }

    def decide(
        self,
        thread_id: str,
        decision: str,
        actor: str = "technologist",
        actor_role: str = "TECHNOLOGIST",
        notes: str | None = None,
    ) -> dict[str, Any]:
        """Resume interrupted human_signoff gate with RBAC enforcement."""
        config = {"configurable": {"thread_id": thread_id}}
        snapshot = self.graph.get_state(config)
        if not snapshot or not snapshot.values:
            raise KeyError(f"Acquisition thread '{thread_id}' not found")
        if not snapshot.next:
            current_status = snapshot.values.get("status", "COMPLETED")
            raise ValueError(
                f"Acquisition thread '{thread_id}' is already finalized ({current_status})"
            )

        proto = snapshot.values.get("protocol_support") or {}
        if (
            decision == "approve_protocol"
            and proto.get("radiologist_approval_required") is True
            and actor_role.strip().upper() not in {"RADIOLOGIST", "ADMIN"}
        ):
            raise PermissionError(
                "Radiologist or Admin role is required to approve a flagged protocol deviation."
            )

        resume_payload = {
            "decision": decision,
            "actor": actor,
            "actor_role": actor_role.strip().upper(),
            "notes": notes,
        }
        result = self.graph.invoke(Command(resume=resume_payload), config=config)
        final_status = result.get("status", "SIGNED_OFF")
        self._upsert_status(
            thread_id,
            result["record_id"],
            result["accession_number"],
            final_status,
        )

        protocol_support = result["protocol_support"]
        acquisition_qc = result["acquisition_qc"]
        dose_stewardship = result["dose_stewardship"]
        ready_for_reading = bool(result.get("ready_for_reading", False))
        handoffs = result.get("handoffs") or _build_handoffs(
            result.get("record") or {},
            protocol_support,
            acquisition_qc,
            dose_stewardship,
            ready_for_reading,
        )

        return {
            "thread_id": thread_id,
            "record_id": result["record_id"],
            "accession_number": result["accession_number"],
            "status": final_status,
            "llm_mode": result.get("llm_mode", detect_llm_mode()),
            "llm_model": result.get("llm_model", get_openai_model()),
            "protocol_support": protocol_support,
            "acquisition_qc": acquisition_qc,
            "dose_stewardship": dose_stewardship,
            "handoffs": handoffs,
            "ready_for_reading": ready_for_reading,
            "decision_record": result.get("decision_record"),
            "audit_trace": result.get("audit_trace", []),
        }

    def close(self) -> None:
        try:
            self.conn.close()
        except Exception:
            pass
