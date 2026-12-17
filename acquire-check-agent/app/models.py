"""Pydantic request/response models and input normalizers for Acquire & Check Agent."""

from __future__ import annotations

import re
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


_NUM_RE = re.compile(r"[-+]?\d+(?:\.\d+)?")


def parse_dose_value(raw: Any) -> float | None:
    """Extract numeric dose value from numbers or formatted strings (e.g. '450 mGy·cm')."""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if val >= 0 else None
    text = str(raw).strip()
    if not text:
        return None
    match = _NUM_RE.search(text.replace(",", ""))
    if not match:
        return None
    try:
        val = float(match.group(0))
        return val if val >= 0 else None
    except ValueError:
        return None


def _as_bool(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if val is None:
        return False
    if isinstance(val, (int, float)):
        return bool(val)
    return str(val).strip().lower() in {"y", "yes", "true", "1", "required", "positive", "pregnant"}


def _as_optional_bool(val: Any) -> bool | None:
    if val is None:
        return None
    if isinstance(val, bool):
        return val
    text = str(val).strip().lower()
    if not text:
        return None
    if text in {"y", "yes", "true", "1", "required", "positive", "pregnant"}:
        return True
    if text in {"n", "no", "false", "0", "none", "negative", "not pregnant"}:
        return False
    return None


def _as_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return None


def _as_float(val: Any) -> float | None:
    return parse_dose_value(val)


def _compute_age(dob_str: str | None, explicit_age: Any) -> int | None:
    parsed_age = _as_int(explicit_age)
    if parsed_age is not None and parsed_age >= 0:
        return parsed_age
    if not dob_str:
        return None
    try:
        dob_date = date.fromisoformat(str(dob_str).strip()[:10])
        today = date.today()
        return (
            today.year
            - dob_date.year
            - ((today.month, today.day) < (dob_date.month, dob_date.day))
        )
    except ValueError:
        return None


class ProtocolRecommendRequest(BaseModel):
    """Request payload for pre-scan Protocol Support recommendation."""

    model_config = ConfigDict(extra="allow")

    order: dict[str, Any] | None = None
    prior_studies: list[dict[str, Any]] = Field(default_factory=list)
    station_ae: str | None = None


class AcquireEvaluateRequest(BaseModel):
    """Request payload for full Stage 2 Acquire & Check LangGraph evaluation."""

    model_config = ConfigDict(extra="allow")

    order: dict[str, Any] | None = None
    prior_studies: list[dict[str, Any]] = Field(default_factory=list)
    protocol_used: str | None = None
    station_ae: str | None = None
    series_count: int | None = None
    images_acquired: int | None = None
    actual_images: int | None = None
    contrast_used: bool | str | None = None
    ctdivol_mgy: float | str | None = None
    dlp_mgycm: float | str | None = None
    dap_gycm2: float | str | None = None
    dose_text: str | None = None
    tech_notes: str | None = None
    mpps_status: str | None = None
    thread_id: str | None = None


class AcquisitionDecisionRequest(BaseModel):
    """Human-in-the-loop sign-off / repeat / protocol approval / escalation decision."""

    decision: Literal["sign_off", "request_repeat", "approve_protocol", "escalate"]
    actor: str = "technologist"
    actor_role: str = "TECHNOLOGIST"
    notes: str | None = None


class ProtocolSupportResult(BaseModel):
    recommended_protocol_id: str
    recommended_protocol_name: str
    alternative_protocol_id: str | None = None
    alternative_protocol_name: str | None = None
    reason: str
    patient_adjustments: list[str] = Field(default_factory=list)
    scanner_compatible: bool = True
    scanner_note: str = ""
    radiologist_approval_required: bool = False
    approval_status: Literal["not_required", "pending", "approved", "rejected"] = "not_required"
    expected_series_count: int = 2
    expected_min_images: int = 20
    contrast_required: bool = False


class AcquisitionQcResult(BaseModel):
    result: Literal["PASS", "WARN", "FAIL"]
    expected_series_count: int
    actual_series_count: int
    expected_min_images: int
    actual_images: int
    completeness_ok: bool
    header_consistency_ok: bool
    issues: list[str] = Field(default_factory=list)
    repeat_requested: bool = False
    repeat_reason: str | None = None
    scanner_fault_suspected: bool = False
    qc_notes_for_reader: str = ""


class DoseStewardshipResult(BaseModel):
    modality: str
    ionizing: bool
    ctdivol_mgy: float | None = None
    dlp_mgycm: float | None = None
    dap_gycm2: float | None = None
    drl_ctdivol_mgy: float | None = None
    drl_dlp_mgycm: float | None = None
    drl_dap_gycm2: float | None = None
    percent_of_drl: float | None = None
    cumulative_dlp_mgycm: float | None = None
    contrast_used: bool = False
    contrast_status: str = "not_applicable"
    alert: bool = False
    alert_reasons: list[str] = Field(default_factory=list)
    alert_reason: str | None = None
    review_required: bool = False
    summary: str = ""


class AcquireHandoffs(BaseModel):
    stage3_reading: dict[str, Any]
    stage6_equipment: dict[str, Any]


class AuditEntry(BaseModel):
    timestamp: str
    agent: str
    action: str
    details: str
    actor: str | None = None


class ProtocolRecommendResponse(BaseModel):
    record_id: str
    accession_number: str
    status: str = "PROTOCOL_ONLY"
    llm_mode: Literal["openai", "rules_fallback"]
    llm_model: str | None = None
    protocol_support: ProtocolSupportResult
    audit_trace: list[AuditEntry] = Field(default_factory=list)


class AcquireEvaluateResponse(BaseModel):
    thread_id: str
    record_id: str
    accession_number: str
    status: str
    llm_mode: Literal["openai", "rules_fallback"]
    llm_model: str | None = None
    protocol_support: ProtocolSupportResult
    acquisition_qc: AcquisitionQcResult
    dose_stewardship: DoseStewardshipResult
    handoffs: AcquireHandoffs
    ready_for_reading: bool = False
    decision_record: dict[str, Any] | None = None
    audit_trace: list[AuditEntry] = Field(default_factory=list)


def extract_raw_record(payload: ProtocolRecommendRequest | AcquireEvaluateRequest | dict[str, Any]) -> dict[str, Any]:
    """Merge flat or nested Section-5 fields into a unified raw dict for normalization."""
    data = payload.model_dump(exclude_none=True) if isinstance(payload, BaseModel) else dict(payload)

    # Check if caller sent Section-5 JSON directly (has patient/procedure/equipment/mpps/dose)
    has_section5_keys = any(
        isinstance(data.get(k), dict) for k in ("patient", "procedure", "equipment", "mpps", "dose")
    )
    if has_section5_keys:
        return data

    order_val = data.get("order")
    if isinstance(order_val, dict):
        merged = dict(order_val)
        for k, v in data.items():
            if k != "order" and v is not None and k not in merged:
                merged[k] = v
            elif k in {
                "prior_studies",
                "protocol_used",
                "station_ae",
                "series_count",
                "images_acquired",
                "actual_images",
                "contrast_used",
                "ctdivol_mgy",
                "dlp_mgycm",
                "dap_gycm2",
                "dose_text",
                "tech_notes",
                "mpps_status",
                "thread_id",
            } and v is not None:
                merged[k] = v
        return merged

    return data


def normalize_acquisition_input(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize flat RIS fields or Section-5 nested JSON into canonical Stage-2 fields."""
    patient = raw.get("patient") if isinstance(raw.get("patient"), dict) else {}
    order_obj = raw.get("order") if isinstance(raw.get("order"), dict) else {}
    procedure = raw.get("procedure") if isinstance(raw.get("procedure"), dict) else {}
    equipment = raw.get("equipment") if isinstance(raw.get("equipment"), dict) else {}
    mpps = raw.get("mpps") if isinstance(raw.get("mpps"), dict) else {}
    qc_obj = raw.get("qc") if isinstance(raw.get("qc"), dict) else {}
    dose_obj = raw.get("dose") if isinstance(raw.get("dose"), dict) else {}
    clinical = raw.get("clinical") if isinstance(raw.get("clinical"), dict) else {}

    record_id = (
        raw.get("record_id")
        or order_obj.get("record_id")
        or order_obj.get("order_id")
        or raw.get("order_id")
        or f"REC-{date.today().strftime('%Y%m%d')}-001"
    )
    accession_number = (
        raw.get("accession_number")
        or order_obj.get("accession_number")
        or f"ACC-{str(record_id)[-8:]}"
    )
    study_instance_uid = (
        raw.get("study_instance_uid")
        or order_obj.get("study_instance_uid")
        or ""
    )

    modality = (
        raw.get("modality") or procedure.get("modality") or "CT"
    ).strip().upper()
    body_part = (
        raw.get("body_part")
        or raw.get("body_site")
        or procedure.get("body_part")
        or procedure.get("body_site")
        or ""
    ).strip()
    description = (
        raw.get("procedure_description")
        or raw.get("description")
        or procedure.get("description")
        or ""
    ).strip()
    indication = (
        raw.get("clinical_indication")
        or raw.get("indication")
        or order_obj.get("indication")
        or clinical.get("indication")
        or ""
    ).strip()

    contrast_raw = (
        raw.get("contrast")
        if raw.get("contrast") is not None
        else raw.get("contrast_planned")
        if raw.get("contrast_planned") is not None
        else procedure.get("contrast")
    )
    contrast_planned = _as_optional_bool(contrast_raw)
    if contrast_planned is None and description:
        desc_l = description.lower()
        if ("w/ contrast" in desc_l or "with contrast" in desc_l) and "without contrast" not in desc_l:
            contrast_planned = True
        elif "without contrast" in desc_l or "non-contrast" in desc_l:
            contrast_planned = False

    contrast_used_raw = (
        raw.get("contrast_used")
        if raw.get("contrast_used") is not None
        else procedure.get("contrast_used")
    )
    contrast_used = (
        _as_bool(contrast_used_raw)
        if contrast_used_raw is not None
        else bool(contrast_planned)
    )

    dob = str(raw.get("dob") or patient.get("dob") or "").strip()
    age = _compute_age(dob, raw.get("age") if raw.get("age") is not None else patient.get("age"))
    pediatric_flag = _as_bool(raw.get("pediatric") or patient.get("pediatric")) or (
        age is not None and age < 18
    )

    preg_raw = (
        raw.get("pregnant")
        if raw.get("pregnant") is not None
        else patient.get("pregnant")
        if patient.get("pregnant") is not None
        else raw.get("pregnancy_status")
        or clinical.get("pregnancy_status")
    )
    pregnant = _as_bool(preg_raw)
    pregnancy_status = str(
        raw.get("pregnancy_status")
        or clinical.get("pregnancy_status")
        or ("pregnant" if pregnant else "")
    ).strip()

    implants_raw = (
        raw.get("implants")
        if raw.get("implants") is not None
        else patient.get("implants")
        if patient.get("implants") is not None
        else raw.get("implants_or_devices")
        or clinical.get("implants_or_devices")
    )
    if isinstance(implants_raw, list):
        implants = [str(x).strip() for x in implants_raw if str(x).strip()]
    elif isinstance(implants_raw, str) and implants_raw.strip():
        if implants_raw.strip().lower() in {"none", "no", "n/a", "nil"}:
            implants = []
        else:
            implants = [s.strip() for s in implants_raw.split(",") if s.strip()]
    else:
        implants = []

    allergy_status = str(
        raw.get("allergy_status")
        or raw.get("allergies")
        or patient.get("allergy_status")
        or clinical.get("allergy_status")
        or ""
    ).strip()

    egfr = _as_float(
        raw.get("egfr")
        if raw.get("egfr") is not None
        else patient.get("egfr")
        if patient.get("egfr") is not None
        else clinical.get("egfr")
    )
    weight_kg = _as_float(
        raw.get("weight_kg")
        if raw.get("weight_kg") is not None
        else patient.get("weight_kg")
    )

    station_ae = str(
        raw.get("station_ae")
        or raw.get("scheduled_station_ae_title")
        or equipment.get("station_ae")
        or ""
    ).strip()

    protocol_used = str(
        raw.get("protocol_used")
        or procedure.get("protocol_used")
        or raw.get("protocol_recommended")
        or procedure.get("protocol_recommended")
        or ""
    ).strip()

    mpps_status = str(
        raw.get("mpps_status")
        or mpps.get("status")
        or "COMPLETED"
    ).strip().upper()

    series_count = _as_int(
        raw.get("series_count")
        if raw.get("series_count") is not None
        else mpps.get("series_count")
    )
    actual_images = _as_int(
        raw.get("actual_images")
        if raw.get("actual_images") is not None
        else raw.get("images_acquired")
        if raw.get("images_acquired") is not None
        else raw.get("image_count")
        if raw.get("image_count") is not None
        else mpps.get("image_count")
    )

    ctdivol_mgy = parse_dose_value(
        raw.get("ctdivol_mgy")
        if raw.get("ctdivol_mgy") is not None
        else dose_obj.get("ctdivol_mgy")
    )
    dlp_mgycm = parse_dose_value(
        raw.get("dlp_mgycm")
        if raw.get("dlp_mgycm") is not None
        else dose_obj.get("dlp_mgycm")
    )
    if dlp_mgycm is None and raw.get("dose_text"):
        dlp_mgycm = parse_dose_value(raw.get("dose_text"))

    dap_gycm2 = parse_dose_value(
        raw.get("dap_gycm2")
        if raw.get("dap_gycm2") is not None
        else dose_obj.get("dap_gycm2")
    )

    tech_notes = str(
        raw.get("tech_notes")
        or qc_obj.get("notes")
        or raw.get("qc_notes")
        or ""
    ).strip()

    return {
        "record_id": str(record_id),
        "accession_number": str(accession_number),
        "study_instance_uid": str(study_instance_uid).strip(),
        "mrn": str(raw.get("mrn") or patient.get("mrn") or "").strip(),
        "patient_name": str(raw.get("patient_name") or patient.get("name") or "").strip(),
        "dob": dob,
        "age": age,
        "pediatric": pediatric_flag,
        "sex": str(raw.get("sex") or patient.get("sex") or "").strip(),
        "weight_kg": weight_kg,
        "egfr": egfr,
        "pregnant": pregnant,
        "pregnancy_status": pregnancy_status,
        "implants": implants,
        "allergy_status": allergy_status,
        "claustrophobia": _as_bool(raw.get("claustrophobia") or patient.get("claustrophobia")),
        "priority": str(raw.get("priority") or order_obj.get("priority") or "routine").strip(),
        "clinical_indication": indication,
        "modality": modality,
        "body_part": body_part,
        "laterality": raw.get("laterality") or procedure.get("laterality"),
        "procedure_code": str(raw.get("procedure_code") or procedure.get("code") or "").strip(),
        "procedure_description": description,
        "contrast_planned": contrast_planned,
        "contrast_used": contrast_used,
        "contrast_reaction": _as_bool(raw.get("contrast_reaction") or raw.get("adverse_reaction")),
        "protocol_used": protocol_used,
        "station_ae": station_ae,
        "mpps_status": mpps_status,
        "technologist": str(raw.get("technologist") or mpps.get("technologist") or "").strip(),
        "series_count": series_count,
        "actual_images": actual_images,
        "ctdivol_mgy": ctdivol_mgy,
        "dlp_mgycm": dlp_mgycm,
        "dap_gycm2": dap_gycm2,
        "drl_dlp_override": parse_dose_value(dose_obj.get("drl_dlp_mgycm") or raw.get("drl_dlp_mgycm")),
        "dose_text": str(raw.get("dose_text") or "").strip(),
        "tech_notes": tech_notes,
        "header_mrn": raw.get("header_mrn"),
        "header_accession": raw.get("header_accession"),
        "header_study_uid": raw.get("header_study_uid"),
        "header_modality": raw.get("header_modality"),
        "header_mismatch": _as_bool(raw.get("header_mismatch")),
        "scanner_fault_suspected": _as_bool(raw.get("scanner_fault_suspected")),
        "prior_studies": list(raw.get("prior_studies") or []),
    }
