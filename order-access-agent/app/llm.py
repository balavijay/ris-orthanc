"""OpenAI structured-output client and clinical prompts for the 3-agent LangGraph workflow."""

from __future__ import annotations

import json
import logging
from typing import Any, Literal

from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

from app.config import (
    get_openai_api_key,
    get_openai_base_url,
    get_openai_model,
    get_openai_reasoning_effort,
    get_openai_timeout,
    is_reasoning_model,
)

logger = logging.getLogger(__name__)


class CompletenessLlmOutput(BaseModel):
    """Structured clinical validation output from the Referral Completeness Agent."""

    acr_appropriateness_score: int = Field(
        ge=1,
        le=9,
        description="ACR Appropriateness Criteria score from 1 (usually not appropriate) to 9 (usually appropriate).",
    )
    additional_missing_items: list[str] = Field(
        default_factory=list,
        description="Any additional missing clinical/referral items beyond deterministic checks.",
    )
    additional_duplicate_notes: list[str] = Field(
        default_factory=list,
        description="Additional clinical observations about potential duplicate or redundant prior imaging.",
    )
    referrer_query: str | None = Field(
        default=None,
        description="Concise query to referring clinician when items are missing; null if complete.",
    )
    summary: str = Field(
        description="Concise 1-2 sentence clinical summary of referral completeness, appropriateness, and prior auth."
    )


class SchedulingLlmOutput(BaseModel):
    """Structured slot selection output from the Scheduling & Capacity Agent."""

    selected_candidate_index: int = Field(
        ge=0,
        description="Zero-based index into the provided conflict-free candidates list for the primary slot.",
    )
    alternative_indices: list[int] = Field(
        default_factory=list,
        description="Up to 2 zero-based indices into the candidates list for alternative slot options.",
    )
    rationale: str = Field(
        description="Concise scheduling rationale citing modality fit, floor proximity/mobility, acuity, and timing."
    )


class PreparationLlmOutput(BaseModel):
    """Structured readiness and prep output from the Patient Preparation Agent."""

    readiness_status: Literal["ready", "at_risk", "not_ready"] = Field(
        description="Overall patient preparation readiness status."
    )
    additional_prep_instructions: list[str] = Field(
        default_factory=list,
        description="Extra procedure- or patient-specific preparation steps not already listed.",
    )
    additional_outstanding_items: list[str] = Field(
        default_factory=list,
        description="Extra pre-visit items requiring coordinator or patient follow-up.",
    )
    escalation_required: bool = Field(
        default=False,
        description="Whether coordinator or radiologist escalation is clinically warranted before exam.",
    )
    clinical_note: str = Field(
        default="",
        description="One-sentence clinical preparation summary for the coordinator.",
    )


def build_openai_chat_model(model: str | None = None) -> ChatOpenAI:
    """Instantiate ChatOpenAI configured for GPT-5 reasoning or standard GPT models."""
    api_key = get_openai_api_key()
    if not api_key:
        raise RuntimeError("OPENAI_API_KEY is not configured")

    resolved_model = (model or get_openai_model()).strip() or "gpt-5"
    kwargs: dict[str, Any] = {
        "model": resolved_model,
        "api_key": api_key,
        "timeout": get_openai_timeout(),
        "max_retries": 0,
    }

    base_url = get_openai_base_url()
    if base_url:
        kwargs["base_url"] = base_url

    if is_reasoning_model(resolved_model):
        kwargs["reasoning_effort"] = get_openai_reasoning_effort()
    else:
        kwargs["temperature"] = 0.1

    return ChatOpenAI(**kwargs)


def _invoke_structured(schema: type[BaseModel], system_prompt: str, user_payload: dict[str, Any]) -> Any | None:
    try:
        llm = build_openai_chat_model()
        structured = llm.with_structured_output(schema)
        messages = [
            ("system", system_prompt),
            ("human", json.dumps(user_payload, default=str)),
        ]
        return structured.invoke(messages)
    except Exception as exc:
        logger.warning(
            "OpenAI structured call (%s) failed, falling back to deterministic rules: %s",
            schema.__name__,
            exc,
        )
        return None


def invoke_completeness_llm(
    order: dict[str, Any],
    baseline: dict[str, Any],
    recent_orders: list[dict[str, Any]],
) -> CompletenessLlmOutput | None:
    """Evaluate referral completeness, ACR appropriateness, and duplicates with OpenAI."""
    system_prompt = (
        "You are the Radiology Referral Completeness Agent in a hospital RIS. "
        "Review the normalized imaging order, deterministic baseline checks, and patient's recent orders. "
        "Confirm ACR Appropriateness (1-9), add at most 2 concise additional_missing_items and at most 2 concise additional_duplicate_notes only if clinically essential, "
        "provide a 1-sentence referrer_query only if items are missing, and write a brief 1-2 sentence clinical summary."
    )
    payload = {
        "order": {
            "accession_number": order.get("accession_number"),
            "modality": order.get("modality"),
            "procedure_code": order.get("procedure_code"),
            "procedure_description": order.get("procedure_description"),
            "body_site": order.get("body_site"),
            "laterality": order.get("laterality"),
            "clinical_indication": order.get("clinical_indication"),
            "priority": order.get("priority"),
            "contrast": order.get("contrast"),
            "allergy_status": order.get("allergy_status"),
            "referring_physician": order.get("referring_physician"),
            "follow_up_source": order.get("follow_up_source"),
        },
        "deterministic_baseline": baseline,
        "patient_recent_orders": recent_orders[:6],
    }
    return _invoke_structured(CompletenessLlmOutput, system_prompt, payload)


def invoke_scheduling_llm(
    order: dict[str, Any],
    top_candidates: list[dict[str, Any]],
) -> SchedulingLlmOutput | None:
    """Select optimal primary & alternative slots from conflict-free candidates using OpenAI."""
    if not top_candidates:
        return None

    system_prompt = (
        "You are the Radiology Scheduling & Capacity Agent. "
        "Select the best conflict-free slot from the indexed `candidates` array (by `index`) "
        "and up to 2 diverse `alternative_indices`. Prioritize acuity (STAT/Urgent/ED), "
        "floor proximity (ground/1st floor for ED, STAT, wheelchair, stretcher, or mobility needs), "
        "and scanner capability fit. Never invent indices outside the candidate list. "
        "Keep `rationale` to 1-2 concise sentences."
    )
    indexed = [
        {
            "index": idx,
            "date": c["date"],
            "time": c["time"],
            "room": c["room"],
            "ae_title": c["ae_title"],
            "floor": c["floor"],
            "score": c["score"],
            "baseline_rationale": c["rationale"],
        }
        for idx, c in enumerate(top_candidates)
    ]
    payload = {
        "order": {
            "accession_number": order.get("accession_number"),
            "modality": order.get("modality"),
            "procedure_description": order.get("procedure_description"),
            "priority": order.get("priority"),
            "ed_patient": order.get("ed_patient"),
            "wheelchair": order.get("wheelchair"),
            "stretcher": order.get("stretcher"),
            "mobility": order.get("mobility"),
            "sedation": order.get("sedation"),
            "portable_required": order.get("portable_required"),
            "preferred_location": order.get("preferred_location"),
            "patient_class": order.get("patient_class"),
        },
        "candidates": indexed,
    }
    return _invoke_structured(SchedulingLlmOutput, system_prompt, payload)


def invoke_preparation_llm(
    order: dict[str, Any],
    completeness: dict[str, Any],
    proposed_slot: dict[str, Any],
    baseline: dict[str, Any],
) -> PreparationLlmOutput | None:
    """Assess patient preparation readiness, safety instructions, and escalations via OpenAI."""
    system_prompt = (
        "You are the Radiology Patient Preparation Agent. "
        "Review the order safety profile, referral completeness, proposed slot, and deterministic baseline prep. "
        "Never downgrade a safety risk (if baseline is at_risk or not_ready, remain at least that severe). "
        "Add at most 2 concise additional_prep_instructions and at most 2 additional_outstanding_items not already covered, "
        "plus a 1-sentence clinical_note."
    )
    payload = {
        "order": {
            "modality": order.get("modality"),
            "procedure_description": order.get("procedure_description"),
            "body_site": order.get("body_site"),
            "contrast": order.get("contrast"),
            "allergy_status": order.get("allergy_status"),
            "contrast_reaction_history": order.get("contrast_reaction_history"),
            "pregnancy_screening_status": order.get("pregnancy_screening_status"),
            "egfr": order.get("egfr"),
            "creatinine": order.get("creatinine"),
            "metformin": order.get("metformin"),
            "sedation": order.get("sedation"),
            "claustrophobia": order.get("claustrophobia"),
            "implants_or_devices": order.get("implants_or_devices"),
            "interpreter_required": order.get("interpreter_required"),
            "preferred_language": order.get("preferred_language"),
        },
        "completeness_status": completeness.get("status"),
        "auth_status": completeness.get("auth_status"),
        "proposed_slot": {
            "date": proposed_slot.get("date"),
            "time": proposed_slot.get("time"),
            "room": proposed_slot.get("room"),
        },
        "deterministic_baseline": baseline,
    }
    return _invoke_structured(PreparationLlmOutput, system_prompt, payload)
