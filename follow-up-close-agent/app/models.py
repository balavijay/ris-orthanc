"""Pydantic request and response schemas for Follow-Up & Close Agent (Project 6)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class ExtractFollowUpRequest(BaseModel):
    """Input payload for Recommendation Extraction + Confidence Scoring LangGraph pipeline."""

    model_config = ConfigDict(extra="allow")

    thread_id: str | None = None
    case_id: str | None = None
    report_id: str | None = None
    record_id: str | None = None
    accession_number: str | None = None
    mrn: str | None = None
    report_text: str | None = None
    report: dict[str, Any] | None = None
    order: dict[str, Any] | None = None
    patient: dict[str, Any] | None = None
    ai_draft: dict[str, Any] | None = None
    acquire_check: dict[str, Any] | None = None
    pacs_metadata: dict[str, Any] | None = None
    prior_studies: list[dict[str, Any]] = Field(default_factory=list)
    existing_cases: list[dict[str, Any]] = Field(default_factory=list)
    signal_overrides: dict[str, Any] | None = None
    component_overrides: dict[str, float] | None = None
    model_version_id: str | None = None
    correlation_id: str | None = None


class ScoreConfidenceRequest(BaseModel):
    """Input payload for deterministic IFU-CONFIDENCE-POC-001 scoring/re-scoring."""

    model_config = ConfigDict(extra="allow")

    signals: dict[str, Any] | None = None
    signal_overrides: dict[str, Any] | None = None
    component_overrides: dict[str, float] | None = None
    extraction: dict[str, Any] | None = None
    report: dict[str, Any] | None = None
    report_text: str | None = None
    order: dict[str, Any] | None = None
    patient: dict[str, Any] | None = None
    ai_draft: dict[str, Any] | None = None
    acquire_check: dict[str, Any] | None = None
    pacs_metadata: dict[str, Any] | None = None
    prior_studies: list[dict[str, Any]] = Field(default_factory=list)
    model_version_id: str | None = None
    evidence_ids: list[str] = Field(default_factory=list)
    correlation_id: str | None = None


class FollowUpDecisionRequest(BaseModel):
    """Human-in-the-loop decision payload enforcing YAML admin_decision_rules and RBAC."""

    model_config = ConfigDict(extra="allow")

    action: Literal["approve", "reject", "escalate", "clinical_resolve"] | None = None
    decision: Literal["approve", "reject", "escalate", "clinical_resolve"] | None = None
    actor: str = ""
    actor_role: str = "ADMIN"
    final_outcome: str | None = None
    expected_row_version: int | None = None
    evidence_reviewed: bool | None = None
    decision_reason: str | None = None
    outcome_change_reason: str | None = None
    rejection_reason_code: str | None = None
    escalation_reason_code: str | None = None
    target_review_role: str | None = None
    clinical_resolution_note: str | None = None
    notes: str | None = None


class OverdueEvaluateRequest(BaseModel):
    """Batch or single-case payload for Agent 2C Overdue Escalation evaluator."""

    model_config = ConfigDict(extra="allow")

    cases: list[dict[str, Any]] = Field(default_factory=list)
    case: dict[str, Any] | None = None
    as_of_date: str | None = None
