"""OpenAI structured-output client and clinical prompts for the 3-agent Acquire & Check workflow."""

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


class ProtocolLlmOutput(BaseModel):
    """Structured clinical protocol output from the Protocol Support Agent."""

    recommended_protocol_id: str | None = Field(
        default=None,
        description="Protocol ID from the provided catalog (e.g., CT-CHEST-PE-v2), or null to keep baseline.",
    )
    alternative_protocol_id: str | None = Field(
        default=None,
        description="Alternative protocol ID from the catalog, or null to keep baseline.",
    )
    additional_adjustments: list[str] = Field(
        default_factory=list,
        description="At most 2 concise patient-specific protocol adjustments not already listed.",
    )
    radiologist_approval_required: bool = Field(
        default=False,
        description="True if protocol deviation, contrast risk, implant, pregnancy, or pediatric protocol needs radiologist sign-off.",
    )
    reason: str = Field(
        description="1-2 short clinical sentences explaining the protocol choice and adjustments."
    )


class QcLlmOutput(BaseModel):
    """Structured image/header QC output from the Acquisition QC Agent."""

    result: Literal["PASS", "WARN", "FAIL"] = Field(
        description="Overall QC status; never downgrade a deterministic WARN or FAIL."
    )
    additional_issues: list[str] = Field(
        default_factory=list,
        description="At most 2 concise QC issues beyond deterministic baseline checks.",
    )
    repeat_requested: bool = Field(
        default=False,
        description="True if immediate repeat scan is warranted while patient is in department.",
    )
    repeat_reason: str | None = Field(
        default=None,
        description="Short reason if repeat_requested is true; null otherwise.",
    )
    scanner_fault_suspected: bool = Field(
        default=False,
        description="True if repeated artifacts or hardware hints suggest scanner service issue (Stage 2->6).",
    )
    qc_notes_for_reader: str = Field(
        description="1-2 short sentences of QC context for the interpreting radiologist (Stage 2->3)."
    )


class DoseLlmOutput(BaseModel):
    """Structured dose stewardship output from the Dose Stewardship Agent."""

    alert: bool = Field(
        default=False,
        description="True if radiation or contrast dose requires stewardship alert; never suppress deterministic alerts.",
    )
    additional_alert_reasons: list[str] = Field(
        default_factory=list,
        description="At most 2 concise dose or contrast stewardship alert notes beyond baseline.",
    )
    summary: str = Field(
        description="1-2 short sentences summarizing dose vs DRL, cumulative exposure, and contrast safety."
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


def _invoke_structured(
    schema: type[BaseModel],
    system_prompt: str,
    user_payload: dict[str, Any],
) -> Any | None:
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


def invoke_protocol_llm(
    record: dict[str, Any],
    baseline: dict[str, Any],
    catalog_summary: list[dict[str, Any]],
) -> ProtocolLlmOutput | None:
    """Evaluate protocol recommendation and patient safety adjustments via OpenAI."""
    system_prompt = (
        "You are the Radiology Protocol Support Agent (Stage 2). "
        "Review the patient/order factors, deterministic baseline protocol, and protocol catalog. "
        "Confirm or refine recommended_protocol_id from the catalog, keep radiologist_approval_required=true "
        "whenever baseline requires it or contrast/implant/pregnancy/pediatric risks exist, "
        "add at most 2 concise additional_adjustments, and write a 1-2 short sentence reason."
    )
    payload = {
        "patient_order": {
            "modality": record.get("modality"),
            "body_part": record.get("body_part"),
            "procedure_description": record.get("procedure_description"),
            "clinical_indication": record.get("clinical_indication"),
            "priority": record.get("priority"),
            "contrast_planned": record.get("contrast_planned"),
            "weight_kg": record.get("weight_kg"),
            "age": record.get("age"),
            "pediatric": record.get("pediatric"),
            "pregnant": record.get("pregnant"),
            "egfr": record.get("egfr"),
            "allergy_status": record.get("allergy_status"),
            "implants": record.get("implants"),
            "claustrophobia": record.get("claustrophobia"),
            "station_ae": record.get("station_ae"),
        },
        "deterministic_baseline": baseline,
        "protocol_catalog": catalog_summary,
    }
    return _invoke_structured(ProtocolLlmOutput, system_prompt, payload)


def invoke_qc_llm(
    record: dict[str, Any],
    protocol_support: dict[str, Any],
    baseline: dict[str, Any],
) -> QcLlmOutput | None:
    """Evaluate acquisition completeness, header consistency, and artifacts via OpenAI."""
    system_prompt = (
        "You are the Radiology Acquisition QC Agent (Stage 2). "
        "Review acquisition completeness, header/UID consistency, tech_notes, and deterministic baseline QC. "
        "Never downgrade baseline result (FAIL > WARN > PASS) or clear repeat_requested/scanner_fault_suspected. "
        "Add at most 2 concise additional_issues and write 1-2 short sentences in qc_notes_for_reader."
    )
    payload = {
        "acquisition": {
            "modality": record.get("modality"),
            "body_part": record.get("body_part"),
            "station_ae": record.get("station_ae"),
            "protocol_used": record.get("protocol_used"),
            "mpps_status": record.get("mpps_status"),
            "series_count": record.get("series_count"),
            "actual_images": record.get("actual_images"),
            "tech_notes": record.get("tech_notes"),
            "header_mismatch": record.get("header_mismatch"),
        },
        "protocol_expectations": {
            "recommended_protocol_id": protocol_support.get("recommended_protocol_id"),
            "expected_series_count": protocol_support.get("expected_series_count"),
            "expected_min_images": protocol_support.get("expected_min_images"),
            "scanner_compatible": protocol_support.get("scanner_compatible"),
        },
        "deterministic_baseline": baseline,
    }
    return _invoke_structured(QcLlmOutput, system_prompt, payload)


def invoke_dose_llm(
    record: dict[str, Any],
    protocol_support: dict[str, Any],
    baseline: dict[str, Any],
) -> DoseLlmOutput | None:
    """Evaluate radiation dose vs DRL, cumulative exposure, and contrast safety via OpenAI."""
    system_prompt = (
        "You are the Radiology Dose Stewardship Agent (Stage 2). "
        "Review radiation dose metrics vs DRLs, cumulative DLP, pregnancy/pediatric flags, contrast use, and baseline. "
        "Never suppress a deterministic alert=true. "
        "Add at most 2 concise additional_alert_reasons only if essential, and write a 1-2 short sentence summary."
    )
    payload = {
        "patient_dose": {
            "modality": record.get("modality"),
            "pregnant": record.get("pregnant"),
            "pediatric": record.get("pediatric"),
            "age": record.get("age"),
            "egfr": record.get("egfr"),
            "allergy_status": record.get("allergy_status"),
            "contrast_used": record.get("contrast_used"),
            "contrast_reaction": record.get("contrast_reaction"),
            "ctdivol_mgy": record.get("ctdivol_mgy"),
            "dlp_mgycm": record.get("dlp_mgycm"),
            "dap_gycm2": record.get("dap_gycm2"),
            "prior_studies_count": len(record.get("prior_studies") or []),
        },
        "protocol_id": protocol_support.get("recommended_protocol_id"),
        "deterministic_baseline": baseline,
    }
    return _invoke_structured(DoseLlmOutput, system_prompt, payload)
