"""3-Agent LangGraph StateGraph for Order & Access orchestration."""

from __future__ import annotations

import logging
import operator
import sqlite3
from datetime import date, datetime, timedelta, timezone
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
    invoke_completeness_llm,
    invoke_preparation_llm,
    invoke_scheduling_llm,
)
from app.models import normalize_order_input
from app.resources import (
    RESOURCE_MASTER,
    extract_floor_tag,
    find_resource,
    get_floor_level,
    strip_floor_tag,
    with_floor_tag,
)

logger = logging.getLogger(__name__)

TIME_SLOTS: list[str] = [
    f"{h:02d}:{m:02d}" for h in range(7, 22) for m in (0, 30)
]


def _merge_llm_mode(left: str, right: str) -> str:
    if left == "rules_fallback" or right == "rules_fallback":
        return "rules_fallback"
    return right or left


class OrderAccessState(TypedDict, total=False):
    thread_id: str
    record_id: str
    accession_number: str
    raw_order: dict[str, Any]
    order: dict[str, Any]
    target_date: str
    occupied_slots: list[dict[str, Any]]
    patient_recent_orders: list[dict[str, Any]]
    available_rooms: list[Any]
    llm_mode: Annotated[str, _merge_llm_mode]
    llm_model: str
    completeness: dict[str, Any]
    proposed_slot: dict[str, Any]
    alternative_slots: list[dict[str, Any]]
    preparation: dict[str, Any]
    status: str
    decision_record: dict[str, Any] | None
    audit_trace: Annotated[list[dict[str, Any]], operator.add]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _default_target_date() -> str:
    return (date.today() + timedelta(days=1)).isoformat()


def _bucket_hhmm(hhmm: str) -> str:
    if not hhmm or len(hhmm) < 5 or ":" not in hhmm:
        return ""
    try:
        hh = int(hhmm[:2])
        mm = int(hhmm[3:5])
    except ValueError:
        return ""
    return f"{hh:02d}:{'00' if mm < 30 else '30'}"


def _merge_unique(existing: list[str], extra: list[str]) -> list[str]:
    merged = list(existing)
    seen = {item.strip().lower() for item in merged if isinstance(item, str) and item.strip()}
    for item in extra:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if cleaned and cleaned.lower() not in seen:
            merged.append(cleaned)
            seen.add(cleaned.lower())
    return merged


def _compute_acr_score(order: dict[str, Any]) -> int:
    modality = order.get("modality", "")
    indication = (order.get("clinical_indication") or "").lower()
    desc = (order.get("procedure_description") or "").lower()
    body = (order.get("body_site") or "").lower()

    if not indication:
        return 3

    high_yield_pairs = {
        "CT": ("pe", "embol", "nodule", "trauma", "pain", "stroke", "bleed", "appendic", "mass", "follow-up", "chest", "abdomen"),
        "MR": ("stroke", "seizure", "tumor", "mass", "spine", "cord", "radiculopathy", "headache", "aneurysm", "knee", "tear", "brain"),
        "US": ("ruq", "gallbladder", "cholecyst", "abdom", "pelv", "renal", "thyroid", "dvt", "pregnan", "mass", "ascites"),
        "MG": ("screen", "lump", "mass", "breast", "mastalgia", "birads", "recall", "dense"),
        "PT": ("staging", "oncolog", "lymphoma", "carcinoma", "cancer", "nodule", "metasta", "fdg"),
        "CR": ("cough", "pneumonia", "fracture", "trauma", "chest", "line", "tube", "effusion", "pain"),
        "DX": ("cough", "pneumonia", "fracture", "trauma", "chest", "arthritis", "pain", "injury"),
    }
    keywords = high_yield_pairs.get(modality, ())
    if any(kw in indication or kw in desc or kw in body for kw in keywords):
        return 9 if modality in {"CT", "MR", "MG", "PT"} else 8
    return 7


def _is_known_allergy_value(allergy_status: str) -> bool:
    return bool((allergy_status or "").strip())


def _has_contrast_allergy(allergy_status: str) -> bool:
    val = (allergy_status or "").strip().lower()
    if not val:
        return False
    benign = {"none", "nkda", "no known allergies", "no known drug allergies", "nka", "no", "negative"}
    if val in benign:
        return False
    return any(
        kw in val
        for kw in ("contrast", "iodine", "gadolinium", "shellfish", "dye", "anaphylax", "allergy", "hives", "rash")
    ) or val not in benign


def referral_completeness_node(state: OrderAccessState) -> dict[str, Any]:
    """Agent 1: Validate referral completeness, ACR score, prior auth, and duplicates."""
    order = state["order"]
    recent_orders = state.get("patient_recent_orders") or []
    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()

    missing_items: list[str] = []
    if not order.get("mrn"):
        missing_items.append("patient MRN")
    if not order.get("patient_name"):
        missing_items.append("patient legal name")
    if not order.get("modality"):
        missing_items.append("imaging modality")
    if not order.get("procedure_description") and not order.get("procedure_code"):
        missing_items.append("procedure code or description")
    if not order.get("clinical_indication"):
        missing_items.append("clinical indication")
    if not order.get("referring_physician"):
        missing_items.append("referring provider")

    if order.get("contrast"):
        if not order.get("clinical_indication") and "clinical indication" not in missing_items:
            missing_items.append("clinical indication (required for contrast)")
        if not _is_known_allergy_value(order.get("allergy_status", "")):
            missing_items.append("allergy_status (required for contrast)")

    acr_score = _compute_acr_score(order)

    # Prior authorization determination
    modality = order.get("modality", "CT")
    priority_l = (order.get("priority") or "Routine").strip().lower()
    is_stat_or_ed = priority_l in {"stat", "emergency", "ed"} or bool(order.get("ed_patient"))
    if order.get("prior_auth_required") is not None:
        prior_auth_required = bool(order["prior_auth_required"])
    else:
        prior_auth_required = (modality in {"CT", "MR", "PT"}) and not is_stat_or_ed

    if not prior_auth_required:
        auth_status = "not_required"
    else:
        raw_auth = (order.get("auth_status") or "").strip().lower()
        auth_status = raw_auth if raw_auth in {"approved", "pending", "denied"} else "pending"

    # Duplicate check against patient_recent_orders
    duplicate_warnings: list[str] = []
    cur_rec = order.get("record_id")
    cur_acc = order.get("accession_number")
    cur_mod = order.get("modality", "").upper()
    cur_body = (order.get("body_site") or "").strip().lower()
    cur_code = (order.get("procedure_code") or "").strip().lower()

    for prev in recent_orders:
        norm_prev = normalize_order_input(prev) if isinstance(prev, dict) else {}
        if not norm_prev:
            continue
        if norm_prev.get("record_id") == cur_rec or norm_prev.get("accession_number") == cur_acc:
            continue
        prev_status = str(prev.get("order_status") or prev.get("status") or "").strip().lower()
        if prev_status == "cancelled":
            continue
        prev_mod = norm_prev.get("modality", "").upper()
        prev_body = (norm_prev.get("body_site") or "").strip().lower()
        prev_code = (norm_prev.get("procedure_code") or "").strip().lower()
        same_mod_body = prev_mod == cur_mod and (
            not cur_body or not prev_body or cur_body == prev_body
        )
        same_code = bool(cur_code and prev_code and cur_code == prev_code)
        if same_mod_body or same_code:
            duplicate_warnings.append(
                f"Recent {prev_mod} {norm_prev.get('body_site') or norm_prev.get('procedure_description')} "
                f"order ({norm_prev.get('accession_number')}) found in patient history."
            )

    if not order.get("modality") and not order.get("procedure_description"):
        comp_status = "invalid"
    elif missing_items:
        comp_status = "incomplete"
    else:
        comp_status = "complete"

    referrer_query: str | None = None
    if missing_items:
        ref_name = order.get("referring_physician") or "Referring Provider"
        referrer_query = (
            f"Query to {ref_name}: Please supply {', '.join(missing_items)} "
            f"for {order.get('procedure_description') or order.get('modality')} "
            f"(Accession {order.get('accession_number')})."
        )

    base_summary = (
        f"Referral is {comp_status} (ACR Appropriateness {acr_score}/9). "
        + (
            f"Missing: {', '.join(missing_items)}. "
            if missing_items
            else "All mandatory clinical and order fields verified. "
        )
        + (
            f"Prior auth: {auth_status}. "
            if prior_auth_required
            else "Prior auth: not required. "
        )
        + (
            f"Duplicate alert(s): {len(duplicate_warnings)}."
            if duplicate_warnings
            else "No duplicate orders detected."
        )
    )

    active_mode = llm_mode
    summary = base_summary
    mode_tag = "[rules_fallback]"

    if llm_mode == "openai":
        baseline_payload = {
            "status": comp_status,
            "acr_appropriateness_score": acr_score,
            "missing_items": missing_items,
            "duplicate_warnings": duplicate_warnings,
            "prior_auth_required": prior_auth_required,
            "auth_status": auth_status,
            "referrer_query": referrer_query,
            "summary": base_summary,
        }
        llm_out = invoke_completeness_llm(order, baseline_payload, recent_orders)
        if llm_out is not None:
            missing_items = _merge_unique(missing_items, llm_out.additional_missing_items)
            duplicate_warnings = _merge_unique(
                duplicate_warnings, llm_out.additional_duplicate_notes
            )
            if not order.get("modality") and not order.get("procedure_description"):
                comp_status = "invalid"
            elif missing_items:
                comp_status = "incomplete"
            else:
                comp_status = "complete"

            acr_score = max(1, min(9, int(llm_out.acr_appropriateness_score)))
            if not order.get("clinical_indication"):
                acr_score = min(acr_score, 4)

            if missing_items:
                if llm_out.referrer_query and llm_out.referrer_query.strip():
                    referrer_query = llm_out.referrer_query.strip()
                elif not referrer_query:
                    ref_name = order.get("referring_physician") or "Referring Provider"
                    referrer_query = (
                        f"Query to {ref_name}: Please supply {', '.join(missing_items)} "
                        f"for {order.get('procedure_description') or order.get('modality')} "
                        f"(Accession {order.get('accession_number')})."
                    )
            else:
                referrer_query = None

            if llm_out.summary and llm_out.summary.strip():
                summary = llm_out.summary.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    completeness = {
        "status": comp_status,
        "acr_appropriateness_score": acr_score,
        "missing_items": missing_items,
        "duplicate_warnings": duplicate_warnings,
        "prior_auth_required": prior_auth_required,
        "auth_status": auth_status,
        "referrer_query": referrer_query,
        "summary": summary,
    }

    return {
        "completeness": completeness,
        "llm_mode": active_mode,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Referral Completeness Agent",
                "action": f"completeness_{comp_status}",
                "details": f"{mode_tag} {summary}",
                "actor": "referral_completeness",
            }
        ],
    }


def _build_occupied_lookup(
    occupied_slots: list[dict[str, Any]],
) -> tuple[set[tuple[str, str, str]], set[tuple[str, str, str]]]:
    """Return (occupied_by_room, occupied_by_ae) key sets of (date, hhmm, identifier_lower)."""
    by_room: set[tuple[str, str, str]] = set()
    by_ae: set[tuple[str, str, str]] = set()
    for slot in occupied_slots:
        if not isinstance(slot, dict):
            continue
        dt_iso = str(slot.get("scheduled_date_time") or "").strip()
        d = str(slot.get("date") or (dt_iso[:10] if len(dt_iso) >= 10 else "")).strip()
        t_raw = str(slot.get("time") or (dt_iso[11:16] if len(dt_iso) >= 16 else "")).strip()
        t = _bucket_hhmm(t_raw)
        if not d or not t:
            continue
        room = str(slot.get("room") or slot.get("scheduled_location") or "").strip()
        ae = str(slot.get("ae_title") or slot.get("scheduled_station_ae_title") or "").strip()
        if room:
            by_room.add((d, t, strip_floor_tag(room).lower()))
        if ae:
            by_ae.add((d, t, ae.lower()))
    return by_room, by_ae


def _normalize_available_rooms(available_rooms: list[Any]) -> set[str]:
    names: set[str] = set()
    for item in available_rooms:
        if isinstance(item, str) and item.strip():
            names.add(strip_floor_tag(item).lower())
        elif isinstance(item, dict):
            r = str(item.get("room") or item.get("scheduled_location") or "").strip()
            if r:
                names.add(strip_floor_tag(r).lower())
    return names


def _score_candidate(
    res: dict[str, Any],
    time_str: str,
    order: dict[str, Any],
    preferred_room_base: str,
) -> tuple[int, str]:
    score = 72
    reasons: list[str] = []

    priority_l = (order.get("priority") or "Routine").strip().lower()
    is_high_acuity = priority_l in {"stat", "emergency", "ed"} or bool(order.get("ed_patient"))
    is_urgent = priority_l == "urgent"
    needs_low_floor = (
        is_high_acuity
        or bool(order.get("wheelchair"))
        or bool(order.get("stretcher"))
        or bool(order.get("mobility"))
    )

    floor_lvl = int(res.get("floor_level", get_floor_level(res.get("floor"))))
    caps = set(res.get("capabilities") or [])

    if needs_low_floor:
        if floor_lvl == 0:
            score += 18
            reasons.append("ground floor proximity for ED/STAT/mobility access")
        elif floor_lvl == 1:
            score += 8
            reasons.append("1st floor proximity")
        elif floor_lvl == 2:
            score -= 12
            reasons.append("2nd floor penalty for mobility/acuity constraint")
        else:
            score -= 22
            reasons.append("3rd floor penalty for mobility/acuity constraint")
    else:
        floor_bonus = {0: 6, 1: 8, 2: 5, 3: 3}.get(floor_lvl, 2)
        score += floor_bonus
        reasons.append(f"{res['floor']} modality suite")

    if is_high_acuity and ("emergency" in caps or "stat" in caps or "trauma" in caps):
        score += 6
        reasons.append("ED/STAT-capable unit")
    if order.get("wheelchair") and "wheelchair_accessible" in caps:
        score += 4
    if order.get("stretcher") and "stretcher_accessible" in caps:
        score += 4
    if order.get("sedation") and "sedation" in caps:
        score += 8
        reasons.append("sedation-equipped bay")
    if order.get("portable_required") and ("portable" in caps or "bedside" in caps):
        score += 12
        reasons.append("portable/bedside capability")

    if preferred_room_base and res["base_room"].lower() == preferred_room_base.lower():
        score += 5
        reasons.append("matches requested room")

    hour = int(time_str[:2])
    if is_high_acuity or is_urgent:
        # Earlier slots score strongly higher for STAT/Urgent
        time_bonus = max(0, 6 - max(0, hour - 7) // 2)
        score += time_bonus
        if hour <= 10:
            reasons.append("earliest urgent slot window")
    else:
        if 8 <= hour <= 15:
            score += 3
            reasons.append("standard daytime capacity")

    clamped = max(0, min(100, score))
    rationale = f"Matched {order.get('modality')} on {res['room']}: " + ", ".join(reasons) + "."
    return clamped, rationale


def scheduling_capacity_node(state: OrderAccessState) -> dict[str, Any]:
    """Agent 2: Match modality/capabilities, avoid conflicts, score floor proximity."""
    order = state["order"]
    target_date = state.get("target_date") or _default_target_date()
    occupied_by_room, occupied_by_ae = _build_occupied_lookup(
        state.get("occupied_slots") or []
    )
    allowed_room_bases = _normalize_available_rooms(state.get("available_rooms") or [])

    modality = (order.get("modality") or "CT").upper()
    preferred_room_base = strip_floor_tag(order.get("preferred_location") or "")

    # Filter active resources matching modality
    compatible_resources = [
        res
        for res in RESOURCE_MASTER
        if res.get("status") == "up"
        and (
            modality in res.get("modalities", [])
            or (modality in {"CR", "DX"} and any(m in res.get("modalities", []) for m in ("CR", "DX")))
        )
    ]
    if not compatible_resources:
        compatible_resources = [res for res in RESOURCE_MASTER if res.get("status") == "up"]

    # If caller specified available_rooms and at least one compatible resource is in it, filter to those
    if allowed_room_bases:
        filtered = [
            res
            for res in compatible_resources
            if res["base_room"].lower() in allowed_room_bases
        ]
        if filtered:
            compatible_resources = filtered

    # If portable explicitly required, prefer portable units first if available
    if order.get("portable_required"):
        portable = [
            res for res in compatible_resources if "portable" in res.get("capabilities", [])
        ]
        if portable:
            compatible_resources = portable

    candidates: list[dict[str, Any]] = []
    for res in compatible_resources:
        base_lower = res["base_room"].lower()
        ae_lower = res["ae_title"].lower()
        for slot_time in TIME_SLOTS:
            if (target_date, slot_time, base_lower) in occupied_by_room:
                continue
            if (target_date, slot_time, ae_lower) in occupied_by_ae:
                continue
            score, rationale = _score_candidate(res, slot_time, order, preferred_room_base)
            candidates.append(
                {
                    "date": target_date,
                    "time": slot_time,
                    "room": res["room"],
                    "ae_title": res["ae_title"],
                    "floor": res["floor"],
                    "score": score,
                    "rationale": rationale,
                    "_floor_level": res["floor_level"],
                }
            )

    # Fallback across next day if target_date is 100% booked
    if not candidates:
        next_day = (date.fromisoformat(target_date) + timedelta(days=1)).isoformat()
        for res in compatible_resources:
            for slot_time in TIME_SLOTS[:6]:
                score, rationale = _score_candidate(res, slot_time, order, preferred_room_base)
                candidates.append(
                    {
                        "date": next_day,
                        "time": slot_time,
                        "room": res["room"],
                        "ae_title": res["ae_title"],
                        "floor": res["floor"],
                        "score": max(0, score - 5),
                        "rationale": rationale + " (Next-day overflow capacity.)",
                        "_floor_level": res["floor_level"],
                    }
                )

    # Sort highest score first, then earliest time, then lowest floor level, then room name
    candidates.sort(
        key=lambda c: (-c["score"], c["date"], c["time"], c["_floor_level"], c["room"])
    )

    for c in candidates:
        c.pop("_floor_level", None)

    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()
    active_mode = llm_mode
    mode_tag = "[rules_fallback]"

    top_candidates = candidates[:8]
    selected_idx = 0
    alternative_indices: list[int] = []
    llm_rationale: str | None = None

    if llm_mode == "openai" and top_candidates:
        llm_out = invoke_scheduling_llm(order, top_candidates)
        if llm_out is not None:
            if 0 <= llm_out.selected_candidate_index < len(top_candidates):
                selected_idx = llm_out.selected_candidate_index
            alternative_indices = [
                idx
                for idx in llm_out.alternative_indices
                if isinstance(idx, int) and 0 <= idx < len(top_candidates) and idx != selected_idx
            ]
            if llm_out.rationale and llm_out.rationale.strip():
                llm_rationale = llm_out.rationale.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    proposed_slot = dict(candidates[selected_idx])
    if llm_rationale:
        proposed_slot["rationale"] = llm_rationale

    # Pick up to 2 diverse alternative slots (honoring LLM alternative indices first)
    alternative_slots: list[dict[str, Any]] = []
    seen_keys = {(proposed_slot["date"], proposed_slot["time"], proposed_slot["room"])}
    for idx in alternative_indices:
        cand = dict(candidates[idx])
        key = (cand["date"], cand["time"], cand["room"])
        if key not in seen_keys:
            alternative_slots.append(cand)
            seen_keys.add(key)
        if len(alternative_slots) >= 2:
            break

    if len(alternative_slots) < 2:
        for idx, cand_raw in enumerate(candidates):
            if idx == selected_idx:
                continue
            cand = dict(cand_raw)
            key = (cand["date"], cand["time"], cand["room"])
            if key in seen_keys:
                continue
            if len(alternative_slots) == 0 or any(
                cand["room"] != alt["room"] or cand["time"] != alt["time"]
                for alt in [proposed_slot, *alternative_slots]
            ):
                alternative_slots.append(cand)
                seen_keys.add(key)
            if len(alternative_slots) >= 2:
                break

    return {
        "proposed_slot": proposed_slot,
        "alternative_slots": alternative_slots,
        "llm_mode": active_mode,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Scheduling & Capacity Agent",
                "action": "slot_proposed",
                "details": (
                    f"{mode_tag} Proposed {proposed_slot['date']} {proposed_slot['time']} in "
                    f"{proposed_slot['room']} ({proposed_slot['ae_title']}) "
                    f"[score={proposed_slot['score']}]. {len(alternative_slots)} alternative(s) generated."
                ),
                "actor": "scheduling_capacity",
            }
        ],
    }


def patient_preparation_node(state: OrderAccessState) -> dict[str, Any]:
    """Agent 3: Evaluate contrast/MRI safety, prep instructions, readiness, and reminders."""
    order = state["order"]
    completeness = state.get("completeness") or {}
    proposed_slot = state["proposed_slot"]

    modality = (order.get("modality") or "CT").upper()
    body_site = (order.get("body_site") or "").lower()
    desc = (order.get("procedure_description") or "").lower()
    contrast = bool(order.get("contrast"))
    allergy_status = order.get("allergy_status", "")

    prep_instructions: list[str] = []
    outstanding_items: list[str] = []
    contrast_premed_required = False
    escalation_required = False
    readiness_status = "ready"

    # Completeness dependency
    if completeness.get("status") != "complete":
        readiness_status = "at_risk"
        for item in completeness.get("missing_items") or []:
            outstanding_items.append(f"Missing referral field: {item}")

    # Contrast readiness
    if contrast:
        if not _is_known_allergy_value(allergy_status):
            readiness_status = "not_ready"
            escalation_required = True
            outstanding_items.append("Confirm patient allergy status prior to IV contrast")
        elif _has_contrast_allergy(allergy_status):
            contrast_premed_required = True
            if readiness_status == "ready":
                readiness_status = "at_risk"
            escalation_required = True
            prep_instructions.append(
                f"Contrast allergy documented ({allergy_status}): 13-hour corticosteroid + diphenhydramine premedication protocol required."
            )
            outstanding_items.append("Verify contrast premedication order & timing")

        egfr = order.get("egfr")
        creatinine = order.get("creatinine")
        if egfr is not None:
            try:
                egfr_val = float(egfr)
                if egfr_val < 30:
                    readiness_status = "not_ready"
                    escalation_required = True
                    outstanding_items.append(
                        f"Critical low eGFR ({egfr_val}): Radiologist/nephrology contrast clearance required"
                    )
                elif egfr_val < 45:
                    if readiness_status == "ready":
                        readiness_status = "at_risk"
                    prep_instructions.append(
                        f"Borderline eGFR ({egfr_val}): Pre/post-procedure IV hydration protocol advised."
                    )
            except (TypeError, ValueError):
                pass
        elif creatinine is None:
            if readiness_status == "ready":
                readiness_status = "at_risk"
            outstanding_items.append("Verify recent eGFR/creatinine (within 30 days) for IV contrast")

        if order.get("metformin"):
            prep_instructions.append(
                "Hold metformin at time of iodinated contrast administration and for 48 hours post-exam pending renal check."
            )

    # MRI safety screening
    if modality == "MR":
        prep_instructions.append(
            "Complete MRI metallic implant, pacemaker, and foreign-body safety screening form prior to Zone III entry."
        )
        if order.get("implants_or_devices"):
            if readiness_status == "ready":
                readiness_status = "at_risk"
            outstanding_items.append(
                f"Verify MR-conditional safety parameters for implant/device: {order['implants_or_devices']}"
            )
        if order.get("mri_safety_screened") is False:
            if readiness_status == "ready":
                readiness_status = "at_risk"
            outstanding_items.append("MRI safety questionnaire not yet completed")
        if order.get("claustrophobia"):
            prep_instructions.append(
                "Claustrophobia noted: confirm oral anxiolytic plan and escort driver if sedated."
            )

    # Sedation checks
    if order.get("sedation"):
        prep_instructions.append(
            "Sedation protocol: NPO 6 hours prior; adult escort/driver required at discharge."
        )
        outstanding_items.append("Confirm sedation consent and responsible escort/driver")
        if readiness_status == "ready":
            readiness_status = "at_risk"

    # Procedure-specific fasting & arrival prep
    if modality == "CT":
        if contrast or "abdom" in body_site or "pelv" in body_site or "abdom" in desc:
            prep_instructions.append(
                "NPO (no solid food) 4 hours prior to CT; maintain oral hydration; arrive 30 minutes before slot."
            )
        else:
            prep_instructions.append("Arrive 15 minutes before scheduled CT slot; wear metal-free clothing.")
    elif modality == "PT":
        prep_instructions.append(
            "PET/CT prep: Strict NPO 6 hours prior (plain water only), avoid strenuous exercise for 24 hours, check fingerstick glucose (<200 mg/dL)."
        )
    elif modality == "US":
        if "pelv" in body_site or "pelv" in desc or "ob" in desc:
            prep_instructions.append(
                "Pelvic ultrasound prep: Drink 32 oz of water 1 hour prior; arrive with a full bladder."
            )
        else:
            prep_instructions.append(
                "Abdominal ultrasound prep: NPO (fasting) 6-8 hours prior to exam."
            )
    elif modality == "MG":
        prep_instructions.append(
            "Mammography prep: Do not apply deodorant, powder, or lotion on breasts or underarms on day of exam."
        )
    else:
        prep_instructions.append(
            "Radiography prep: Remove jewelry/metal over target anatomy; arrive 15 minutes early."
        )

    # Prior auth reminder in preparation if pending/denied
    if completeness.get("prior_auth_required") and completeness.get("auth_status") in {"pending", "denied"}:
        if completeness.get("auth_status") == "denied":
            readiness_status = "not_ready"
            escalation_required = True
        elif readiness_status == "ready":
            readiness_status = "at_risk"
        outstanding_items.append(
            f"Insurance prior authorization status: {completeness.get('auth_status')}"
        )

    # Reminder schedule (72h and 24h prior)
    channel = order.get("contact_preference") or "SMS"
    slot_dt_str = f"{proposed_slot['date']}T{proposed_slot['time']}:00"
    try:
        slot_dt = datetime.fromisoformat(slot_dt_str)
    except ValueError:
        slot_dt = datetime.now(timezone.utc) + timedelta(days=3)

    reminder_schedule = [
        {
            "offset_hours": 72,
            "channel": channel,
            "scheduled_for": (slot_dt - timedelta(hours=72)).strftime("%Y-%m-%dT%H:%M:%S"),
            "message": f"72h reminder ({channel}): Upcoming {modality} at {proposed_slot['room']} on {proposed_slot['date']} {proposed_slot['time']}. Review prep instructions.",
            "status": "scheduled",
        },
        {
            "offset_hours": 24,
            "channel": channel,
            "scheduled_for": (slot_dt - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%S"),
            "message": f"24h confirmation ({channel}): Please confirm arrival for {proposed_slot['date']} {proposed_slot['time']} ({proposed_slot['room']}).",
            "status": "scheduled",
        },
    ]

    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()
    active_mode = llm_mode
    mode_tag = "[rules_fallback]"
    clinical_note = ""

    if llm_mode == "openai":
        baseline_prep = {
            "readiness_status": readiness_status,
            "prep_instructions": prep_instructions,
            "outstanding_items": outstanding_items,
            "contrast_premed_required": contrast_premed_required,
            "escalation_required": escalation_required,
        }
        llm_out = invoke_preparation_llm(order, completeness, proposed_slot, baseline_prep)
        if llm_out is not None:
            severity_rank = {"ready": 0, "at_risk": 1, "not_ready": 2}
            if severity_rank.get(llm_out.readiness_status, 0) > severity_rank.get(readiness_status, 0):
                readiness_status = llm_out.readiness_status
            escalation_required = escalation_required or bool(llm_out.escalation_required)
            prep_instructions = _merge_unique(
                prep_instructions, llm_out.additional_prep_instructions
            )
            outstanding_items = _merge_unique(
                outstanding_items, llm_out.additional_outstanding_items
            )
            clinical_note = (llm_out.clinical_note or "").strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    preparation = {
        "readiness_status": readiness_status,
        "prep_instructions": prep_instructions,
        "outstanding_items": outstanding_items,
        "contrast_premed_required": contrast_premed_required,
        "escalation_required": escalation_required,
        "reminder_schedule": reminder_schedule,
    }

    return {
        "preparation": preparation,
        "status": "PENDING_CONFIRMATION",
        "llm_mode": active_mode,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Patient Preparation Agent",
                "action": f"readiness_{readiness_status}",
                "details": (
                    f"{mode_tag} Readiness={readiness_status}, premed={contrast_premed_required}, "
                    f"escalation={escalation_required}, outstanding={len(outstanding_items)}."
                    + (f" {clinical_note}" if clinical_note else "")
                ),
                "actor": "patient_preparation",
            }
        ],
    }


def human_approval_node(state: OrderAccessState) -> dict[str, Any]:
    """Pause workflow via LangGraph interrupt() for Scheduling Coordinator decision."""
    payload = {
        "thread_id": state.get("thread_id"),
        "record_id": state.get("record_id"),
        "accession_number": state.get("accession_number"),
        "proposed_slot": state.get("proposed_slot"),
        "completeness": state.get("completeness"),
        "preparation": state.get("preparation"),
    }
    decision_input = interrupt(payload)

    decision = str(decision_input.get("decision") or "confirm").strip().lower()
    actor = str(decision_input.get("actor") or "scheduling_coordinator").strip()
    notes = decision_input.get("notes")
    modified_slot = decision_input.get("modified_slot")

    proposed_slot = dict(state.get("proposed_slot") or {})
    if decision == "modify" and isinstance(modified_slot, dict):
        mod_room_raw = str(modified_slot.get("room") or proposed_slot.get("room") or "").strip()
        res = find_resource(
            room=mod_room_raw,
            ae_title=modified_slot.get("ae_title"),
        )
        resolved_room = res["room"] if res else with_floor_tag(mod_room_raw)
        resolved_ae = (
            str(modified_slot.get("ae_title") or "").strip()
            or (res["ae_title"] if res else proposed_slot.get("ae_title", ""))
        )
        resolved_floor = (
            res["floor"]
            if res
            else (extract_floor_tag(resolved_room) or proposed_slot.get("floor", "1st floor"))
        )
        proposed_slot = {
            "date": str(modified_slot.get("date") or proposed_slot.get("date")),
            "time": str(modified_slot.get("time") or proposed_slot.get("time"))[:5],
            "room": resolved_room,
            "ae_title": resolved_ae,
            "floor": resolved_floor,
            "score": proposed_slot.get("score", 85),
            "rationale": f"Coordinator modified slot ({notes or 'manual override'}).",
        }
        final_status = "CONFIRMED"
    elif decision == "reject":
        final_status = "REJECTED"
    else:
        final_status = "CONFIRMED"

    decision_record = {
        "decision": decision,
        "actor": actor,
        "notes": notes,
        "decided_at": _utc_now_iso(),
        "final_slot": proposed_slot if final_status == "CONFIRMED" else None,
    }

    return {
        "proposed_slot": proposed_slot,
        "status": final_status,
        "decision_record": decision_record,
        "audit_trace": [
            {
                "timestamp": decision_record["decided_at"],
                "agent": "Human Coordinator Gate",
                "action": f"coordinator_{decision}",
                "details": (
                    f"Coordinator {actor} executed '{decision}' -> {final_status}"
                    + (
                        f" ({proposed_slot.get('date')} {proposed_slot.get('time')} in {proposed_slot.get('room')})"
                        if final_status == "CONFIRMED"
                        else ""
                    )
                    + (f". Notes: {notes}" if notes else "")
                ),
                "actor": actor,
            }
        ],
    }


def create_sqlite_checkpointer(db_path: str | None = None) -> tuple[SqliteSaver, sqlite3.Connection]:
    """Create and initialize a thread-safe SqliteSaver checkpointer."""
    path_str = db_path or str(CHECKPOINT_DB_PATH)
    if path_str != ":memory:":
        from pathlib import Path

        Path(path_str).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path_str, check_same_thread=False)
    saver = SqliteSaver(conn)
    saver.setup()
    return saver, conn


def build_order_access_graph(checkpointer: SqliteSaver | None = None):
    """Build and compile the parallelized 3-agent + human approval LangGraph StateGraph."""
    builder = StateGraph(OrderAccessState)
    builder.add_node("referral_completeness", referral_completeness_node)
    builder.add_node("scheduling_capacity", scheduling_capacity_node)
    builder.add_node("patient_preparation", patient_preparation_node)
    builder.add_node("human_approval", human_approval_node)

    builder.add_edge(START, "referral_completeness")
    builder.add_edge(START, "scheduling_capacity")
    builder.add_edge("referral_completeness", "patient_preparation")
    builder.add_edge("scheduling_capacity", "patient_preparation")
    builder.add_edge("patient_preparation", "human_approval")
    builder.add_edge("human_approval", END)

    return builder.compile(checkpointer=checkpointer)


class OrderAccessWorkflowService:
    """Wrapper managing the compiled LangGraph workflow and SQLite checkpointer."""

    def __init__(self, db_path: str | None = None) -> None:
        self.checkpointer, self.conn = create_sqlite_checkpointer(db_path)
        self.graph = build_order_access_graph(self.checkpointer)
        self._ensure_metadata_table()

    def _ensure_metadata_table(self) -> None:
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS proposal_status_index (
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
            INSERT INTO proposal_status_index (thread_id, record_id, accession_number, status, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(thread_id) DO UPDATE SET
                status = excluded.status,
                updated_at = excluded.updated_at
            """,
            (thread_id, record_id, accession_number, status, _utc_now_iso()),
        )
        self.conn.commit()

    def pending_proposals_count(self) -> int:
        row = self.conn.execute(
            "SELECT COUNT(*) FROM proposal_status_index WHERE status = 'PENDING_CONFIRMATION'"
        ).fetchone()
        return int(row[0]) if row else 0

    def propose(
        self,
        raw_order: dict[str, Any],
        target_date: str | None = None,
        occupied_slots: list[dict[str, Any]] | None = None,
        patient_recent_orders: list[dict[str, Any]] | None = None,
        available_rooms: list[Any] | None = None,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        norm = normalize_order_input(raw_order)
        record_id = norm["record_id"]
        accession_number = norm["accession_number"]
        tid = thread_id or f"oa-{record_id}-{int(datetime.now(timezone.utc).timestamp() * 1000)}"
        llm_mode = detect_llm_mode()
        llm_model = get_openai_model()

        initial_state: OrderAccessState = {
            "thread_id": tid,
            "record_id": record_id,
            "accession_number": accession_number,
            "raw_order": raw_order,
            "order": norm,
            "target_date": target_date or _default_target_date(),
            "occupied_slots": list(occupied_slots or []),
            "patient_recent_orders": list(patient_recent_orders or []),
            "available_rooms": list(available_rooms or []),
            "llm_mode": llm_mode,
            "llm_model": llm_model,
            "audit_trace": [
                {
                    "timestamp": _utc_now_iso(),
                    "agent": "Order & Access Orchestrator",
                    "action": "workflow_started",
                    "details": f"Started 3-agent LangGraph pipeline ({llm_mode}:{llm_model}) for {accession_number} ({norm['modality']}).",
                    "actor": "system",
                }
            ],
        }

        config = {"configurable": {"thread_id": tid}}
        result = self.graph.invoke(initial_state, config=config)
        self._upsert_status(tid, record_id, accession_number, "PENDING_CONFIRMATION")

        return {
            "thread_id": tid,
            "record_id": record_id,
            "accession_number": accession_number,
            "status": result.get("status", "PENDING_CONFIRMATION"),
            "llm_mode": result.get("llm_mode", llm_mode),
            "llm_model": result.get("llm_model", llm_model),
            "completeness": result["completeness"],
            "proposed_slot": result["proposed_slot"],
            "alternative_slots": result.get("alternative_slots", []),
            "preparation": result["preparation"],
            "audit_trace": result.get("audit_trace", []),
        }

    def decide(
        self,
        thread_id: str,
        decision: str,
        actor: str = "scheduling_coordinator",
        modified_slot: dict[str, Any] | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        config = {"configurable": {"thread_id": thread_id}}
        snapshot = self.graph.get_state(config)
        if not snapshot or not snapshot.values:
            raise KeyError(f"Proposal thread '{thread_id}' not found")
        if not snapshot.next:
            current_status = snapshot.values.get("status", "COMPLETED")
            raise ValueError(
                f"Proposal thread '{thread_id}' is already finalized ({current_status})"
            )

        resume_payload = {
            "decision": decision,
            "actor": actor,
            "modified_slot": modified_slot,
            "notes": notes,
        }
        result = self.graph.invoke(Command(resume=resume_payload), config=config)
        final_status = result.get("status", "CONFIRMED")
        self._upsert_status(
            thread_id,
            result["record_id"],
            result["accession_number"],
            final_status,
        )
        return {
            "thread_id": thread_id,
            "record_id": result["record_id"],
            "accession_number": result["accession_number"],
            "status": final_status,
            "llm_mode": result.get("llm_mode", detect_llm_mode()),
            "llm_model": result.get("llm_model", get_openai_model()),
            "proposed_slot": result["proposed_slot"],
            "alternative_slots": result.get("alternative_slots", []),
            "completeness": result["completeness"],
            "preparation": result["preparation"],
            "decision_record": result.get("decision_record"),
            "audit_trace": result.get("audit_trace", []),
        }

    def close(self) -> None:
        try:
            self.conn.close()
        except Exception:
            pass
