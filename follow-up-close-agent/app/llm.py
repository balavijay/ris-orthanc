"""OpenAI structured-output client and guardrailed prompts for Follow-Up & Close Agent."""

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


class ExtractionEnrichmentOutput(BaseModel):
    """Structured NLP enrichment from Recommendation Extraction Agent (2A)."""

    finding: str | None = Field(
        default=None,
        description="Concise canonical finding label (e.g., 'Solid pulmonary nodule'), or null to keep baseline.",
    )
    location: str | None = Field(
        default=None,
        description="Anatomic location (e.g., 'Right lower lobe'), or null to keep baseline.",
    )
    next_exam: str | None = Field(
        default=None,
        description="Recommended follow-up exam description, or null to keep baseline.",
    )
    action: str | None = Field(
        default=None,
        description="Concise follow-up action text, or null to keep baseline.",
    )
    suggested_outcome: Literal[
        "Plan next visit",
        "Return to radiology",
        "Escalate",
        "No further action",
    ] = Field(
        description="Suggested workflow outcome; never downgrade deterministic Escalate or Return to radiology."
    )
    needs_human_review: bool = Field(
        default=False,
        description="True if ambiguous, missing interval, or conflicting sections require human review.",
    )
    additional_review_reasons: list[str] = Field(
        default_factory=list,
        description="At most 2 concise review reasons beyond baseline.",
    )
    clinical_rationale: str = Field(
        description="1-2 short clinical sentences explaining the follow-up recommendation and evidence."
    )


class CoordinatorSummaryOutput(BaseModel):
    """Structured coordinator action plan from Follow-up Coordinator Agent (2B)."""

    coordinator_summary: str = Field(
        description="1-2 concise sentences describing the post-decision coordinator handoff and next steps."
    )
    patient_reminder_draft: str = Field(
        description="1 short empathetic patient-friendly reminder sentence (no diagnostic claims)."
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


def invoke_extraction_llm(
    report_text: str,
    baseline_extraction: dict[str, Any],
) -> ExtractionEnrichmentOutput | None:
    """Enrich extracted recommendation fields and rationale via OpenAI without altering numeric scores."""
    system_prompt = (
        "You are the Incidental Finding Recommendation Extraction Agent (Stage 5). "
        "Review the radiology report text and deterministic baseline extraction. "
        "Refine the clinical wording of finding/location/next_exam/action if helpful, "
        "never clear needs_human_review=true if baseline flagged it, and write a concise 1-2 sentence clinical_rationale. "
        "Do NOT invent numeric confidence scores."
    )
    payload = {
        "report_text": report_text[:4000],
        "deterministic_baseline": baseline_extraction,
    }
    return _invoke_structured(ExtractionEnrichmentOutput, system_prompt, payload)


def invoke_coordinator_llm(
    extraction: dict[str, Any],
    confidence: dict[str, Any],
    decision_record: dict[str, Any],
    actions: dict[str, Any],
) -> CoordinatorSummaryOutput | None:
    """Generate concise coordinator handoff summary and reminder draft via OpenAI."""
    system_prompt = (
        "You are the Follow-up Coordinator Agent (Stage 5). "
        "Summarize the finalized follow-up coordinator actions and draft a brief patient reminder sentence. "
        "Never alter numeric confidence scores, bands, or decision outcomes."
    )
    payload = {
        "finding": extraction.get("finding"),
        "location": extraction.get("location"),
        "next_exam": extraction.get("next_exam"),
        "interval": extraction.get("interval"),
        "confidence_band": confidence.get("confidence_band"),
        "final_outcome": decision_record.get("final_outcome"),
        "actions": actions,
    }
    return _invoke_structured(CoordinatorSummaryOutput, system_prompt, payload)
