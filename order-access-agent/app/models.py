"""Pydantic models and input normalizers for the Order & Access Agent."""

from __future__ import annotations

from datetime import date
from typing import Any, Literal
from pydantic import BaseModel, Field


class OccupiedSlot(BaseModel):
    date: str | None = None
    time: str | None = None
    room: str | None = None
    ae_title: str | None = None
    scheduled_date_time: str | None = None
    scheduled_location: str | None = None
    scheduled_station_ae_title: str | None = None


class ProposeRequest(BaseModel):
    order: dict[str, Any]
    target_date: str | None = None
    occupied_slots: list[OccupiedSlot | dict[str, Any]] = Field(default_factory=list)
    patient_recent_orders: list[dict[str, Any]] = Field(default_factory=list)
    available_rooms: list[str | dict[str, Any]] = Field(default_factory=list)


class ProposeBatchRequest(BaseModel):
    items: list[ProposeRequest] | None = None
    orders: list[dict[str, Any]] | None = None
    target_date: str | None = None
    occupied_slots: list[OccupiedSlot | dict[str, Any]] = Field(default_factory=list)
    patient_recent_orders: list[dict[str, Any]] = Field(default_factory=list)
    available_rooms: list[str | dict[str, Any]] = Field(default_factory=list)


class ModifiedSlotInput(BaseModel):
    date: str
    time: str
    room: str
    ae_title: str | None = None


class DecisionRequest(BaseModel):
    decision: Literal["confirm", "modify", "reject"]
    actor: str = "scheduling_coordinator"
    modified_slot: ModifiedSlotInput | None = None
    notes: str | None = None


class IffaIntakeRequest(BaseModel):
    source_case_id: str
    mrn: str
    patient_name: str
    source_finding: str
    recommended_exam: str
    modality: str
    body_site: str = "Chest"
    contrast: bool = False
    interval_months: int = 6
    report_date: str | None = None
    priority: str = "Routine"
    dob: str | None = None
    sex: str | None = None
    referring_physician: str | None = None
    facility: str | None = None
    occupied_slots: list[OccupiedSlot | dict[str, Any]] = Field(default_factory=list)
    patient_recent_orders: list[dict[str, Any]] = Field(default_factory=list)
    available_rooms: list[str | dict[str, Any]] = Field(default_factory=list)


class CompletenessResult(BaseModel):
    status: Literal["complete", "incomplete", "invalid"]
    acr_appropriateness_score: int = Field(ge=1, le=9)
    missing_items: list[str] = Field(default_factory=list)
    duplicate_warnings: list[str] = Field(default_factory=list)
    prior_auth_required: bool = False
    auth_status: str = "not_required"
    referrer_query: str | None = None
    summary: str = ""


class SlotProposal(BaseModel):
    date: str
    time: str
    room: str
    ae_title: str
    floor: str
    score: int = Field(ge=0, le=100)
    rationale: str


class ReminderItem(BaseModel):
    offset_hours: int
    channel: str
    scheduled_for: str
    message: str
    status: str = "scheduled"


class PreparationResult(BaseModel):
    readiness_status: Literal["ready", "at_risk", "not_ready"]
    prep_instructions: list[str] = Field(default_factory=list)
    outstanding_items: list[str] = Field(default_factory=list)
    contrast_premed_required: bool = False
    escalation_required: bool = False
    reminder_schedule: list[ReminderItem] = Field(default_factory=list)


class AuditEntry(BaseModel):
    timestamp: str
    agent: str
    action: str
    details: str
    actor: str | None = None


class ProposeResponse(BaseModel):
    thread_id: str
    record_id: str
    accession_number: str
    status: str
    llm_mode: Literal["openai", "rules_fallback", "rules"]
    llm_model: str | None = None
    completeness: CompletenessResult
    proposed_slot: SlotProposal
    alternative_slots: list[SlotProposal] = Field(default_factory=list)
    preparation: PreparationResult
    audit_trace: list[AuditEntry] = Field(default_factory=list)


def _as_bool(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if val is None:
        return False
    if isinstance(val, (int, float)):
        return bool(val)
    return str(val).strip().lower() in {"y", "yes", "true", "1", "required"}


def normalize_order_input(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize flat RIS order dict or Section-5 nested JSON into canonical fields."""
    patient = raw.get("patient") if isinstance(raw.get("patient"), dict) else {}
    order_obj = raw.get("order") if isinstance(raw.get("order"), dict) else {}
    procedure = raw.get("procedure") if isinstance(raw.get("procedure"), dict) else {}
    clinical = raw.get("clinical") if isinstance(raw.get("clinical"), dict) else {}
    referrer = raw.get("referrer") if isinstance(raw.get("referrer"), dict) else {}
    insurance = raw.get("insurance") if isinstance(raw.get("insurance"), dict) else {}
    scheduling = raw.get("scheduling") if isinstance(raw.get("scheduling"), dict) else {}

    record_id = (
        raw.get("record_id")
        or order_obj.get("order_id")
        or raw.get("order_id")
        or f"ORD-{date.today().strftime('%Y%m%d')}-001"
    )
    accession_number = (
        raw.get("accession_number")
        or order_obj.get("accession_number")
        or f"ACC-{str(record_id)[-8:]}"
    )

    contrast_raw = (
        raw.get("contrast_planned")
        if raw.get("contrast_planned") is not None
        else raw.get("contrast")
        if raw.get("contrast") is not None
        else procedure.get("contrast")
    )
    sedation_raw = (
        raw.get("sedation_required")
        if raw.get("sedation_required") is not None
        else raw.get("sedation")
        if raw.get("sedation") is not None
        else procedure.get("sedation")
    )

    modality = (
        raw.get("modality") or procedure.get("modality") or "CT"
    ).strip().upper()

    description = (
        raw.get("procedure_description")
        or raw.get("description")
        or procedure.get("description")
        or ""
    ).strip()

    # Infer contrast if description mentions w/ contrast or IV contrast and not explicitly False
    if contrast_raw is None and description:
        desc_l = description.lower()
        if ("w/ contrast" in desc_l or "with contrast" in desc_l or "w/ & w/o" in desc_l) and (
            "without contrast" not in desc_l
        ):
            contrast_raw = True

    priority = (
        raw.get("priority") or order_obj.get("priority") or "Routine"
    ).strip()

    allergy_status = (
        raw.get("allergy_status")
        or raw.get("allergies")
        or patient.get("allergy_status")
        or clinical.get("allergy_status")
        or ""
    )

    egfr = raw.get("egfr") if raw.get("egfr") is not None else clinical.get("egfr")
    creatinine = (
        raw.get("creatinine")
        if raw.get("creatinine") is not None
        else clinical.get("creatinine")
    )

    icd10 = raw.get("icd10") or clinical.get("icd10") or []
    if isinstance(icd10, str):
        icd10 = [c.strip() for c in icd10.split(",") if c.strip()]

    prior_auth_raw = (
        raw.get("prior_auth_required")
        if raw.get("prior_auth_required") is not None
        else insurance.get("prior_auth_required")
    )
    auth_status = (
        raw.get("auth_status") or insurance.get("auth_status") or ""
    ).strip().lower()

    mobility = (
        raw.get("mobility")
        or raw.get("transport_needs")
        or patient.get("mobility")
        or ""
    ).strip().lower()

    return {
        "record_id": str(record_id),
        "accession_number": str(accession_number),
        "mrn": str(raw.get("mrn") or patient.get("mrn") or "").strip(),
        "patient_name": str(
            raw.get("patient_name") or patient.get("name") or ""
        ).strip(),
        "dob": str(raw.get("dob") or patient.get("dob") or "").strip(),
        "sex": str(raw.get("sex") or patient.get("sex") or "").strip(),
        "contact_preference": str(
            raw.get("contact_preference")
            or patient.get("contact_preference")
            or "SMS"
        ).strip(),
        "preferred_language": str(
            raw.get("preferred_language")
            or patient.get("preferred_language")
            or "en"
        ).strip(),
        "modality": modality,
        "procedure_code": str(
            raw.get("procedure_code")
            or raw.get("code")
            or procedure.get("code")
            or ""
        ).strip(),
        "procedure_description": description,
        "body_site": str(
            raw.get("body_site")
            or raw.get("body_part")
            or procedure.get("body_part")
            or ""
        ).strip(),
        "laterality": raw.get("laterality") or procedure.get("laterality"),
        "contrast": _as_bool(contrast_raw),
        "sedation": _as_bool(sedation_raw),
        "clinical_indication": str(
            raw.get("clinical_indication")
            or raw.get("indication")
            or clinical.get("indication")
            or ""
        ).strip(),
        "icd10": icd10,
        "follow_up_source": raw.get("follow_up_source")
        or clinical.get("follow_up_source"),
        "referring_physician": str(
            raw.get("referring_physician")
            or raw.get("referrer_name")
            or referrer.get("name")
            or ""
        ).strip(),
        "priority": priority,
        "allergy_status": str(allergy_status).strip(),
        "pregnancy_status": str(
            raw.get("pregnancy_status") or clinical.get("pregnancy_status") or ""
        ).strip(),
        "egfr": egfr,
        "creatinine": creatinine,
        "mri_safety_screened": raw.get("mri_safety_screened"),
        "implants_or_devices": raw.get("implants_or_devices")
        or clinical.get("implants_or_devices"),
        "claustrophobia": _as_bool(raw.get("claustrophobia")),
        "metformin": _as_bool(raw.get("metformin") or clinical.get("metformin")),
        "prior_auth_required": (
            _as_bool(prior_auth_raw) if prior_auth_raw is not None else None
        ),
        "auth_status": auth_status,
        "auth_number": raw.get("auth_number") or insurance.get("auth_number"),
        "facility": str(
            raw.get("facility")
            or scheduling.get("facility")
            or scheduling.get("preferred_site")
            or ""
        ).strip(),
        "preferred_site": str(
            raw.get("preferred_site") or scheduling.get("preferred_site") or ""
        ).strip(),
        "preferred_location": str(
            raw.get("scheduled_location")
            or raw.get("preferred_location")
            or ""
        ).strip(),
        "due_by": raw.get("due_by") or scheduling.get("due_by"),
        "mobility": mobility,
        "wheelchair": _as_bool(raw.get("wheelchair"))
        or ("wheelchair" in mobility),
        "stretcher": _as_bool(raw.get("stretcher"))
        or ("stretcher" in mobility)
        or ("inpatient" in mobility),
        "portable_required": _as_bool(raw.get("portable_required"))
        or ("portable" in description.lower())
        or ("bedside" in description.lower()),
        "ed_patient": _as_bool(raw.get("ed_patient"))
        or ("ed" in str(raw.get("patient_class") or "").lower())
        or ("emergency" in str(raw.get("ordering_department") or referrer.get("department") or "").lower()),
        "no_show_history": int(raw.get("no_show_history") or 0),
        "order_date_time": raw.get("order_date_time") or order_obj.get("ordered_at"),
    }
