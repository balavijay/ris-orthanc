"""LangGraph StateGraph for Follow-Up & Close Agent (Project 6)."""

from __future__ import annotations

import operator
import sqlite3
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Any, TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from app.confidence_rules import (
    DecisionGateError,
    score_confidence,
    validate_decision_gate,
)
from app.config import (
    CHECKPOINT_DB_PATH,
    detect_llm_mode,
    get_openai_model,
)
from app.guidelines import (
    _compose_report_text,
    derive_confidence_signals,
    extract_recommendation,
)
from app.llm import invoke_coordinator_llm, invoke_extraction_llm


class FollowUpState(TypedDict, total=False):
    thread_id: str
    case_id: str
    record_id: str
    report_id: str
    accession_number: str
    mrn: str
    context: dict[str, Any]
    llm_mode: str
    llm_model: str
    extraction: dict[str, Any]
    case_creation_action: str
    linked_case_id: str | None
    signals: dict[str, Any]
    confidence: dict[str, Any]
    row_version: int
    evidence_reviewed: bool
    evidence_reviewed_by: str | None
    evidence_reviewed_at: str | None
    decision_record: dict[str, Any] | None
    coordinator_actions: dict[str, Any] | None
    status: str
    due_date: str | None
    audit_trace: Annotated[list[dict[str, Any]], operator.add]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _compute_due_date(interval: dict[str, Any] | None, base_date: date | None = None) -> str | None:
    if not interval or interval.get("value") is None:
        return None
    val = int(interval["value"])
    unit = str(interval.get("unit") or "months").lower()
    ref = base_date or datetime.now(timezone.utc).date()
    if unit.startswith("day"):
        due = ref + timedelta(days=val)
    elif unit.startswith("week"):
        due = ref + timedelta(weeks=val)
    elif unit.startswith("year"):
        due = ref + timedelta(days=val * 365)
    else:
        # Approximate month as 30 days for deterministic calendar target
        due = ref + timedelta(days=val * 30)
    return due.isoformat()


def _merge_reasons(existing: list[str], extra: list[str], max_extra: int = 2) -> list[str]:
    merged = list(existing)
    seen = {x.strip().lower() for x in merged if isinstance(x, str) and x.strip()}
    added = 0
    for item in extra:
        if added >= max_extra:
            break
        cleaned = str(item or "").strip()
        if cleaned and cleaned.lower() not in seen:
            merged.append(cleaned)
            seen.add(cleaned.lower())
            added += 1
    return merged


def recommendation_extraction_node(state: FollowUpState) -> dict[str, Any]:
    """Agent 2A: Extract 6-field recommendation, evidence span, guideline, and case creation rule."""
    ctx = state.get("context") or {}
    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()

    report = ctx.get("report")
    report_text = ctx.get("report_text")
    full_text = _compose_report_text(report, report_text)

    extraction = extract_recommendation(
        report=report,
        report_text=report_text,
        order=ctx.get("order"),
        patient=ctx.get("patient"),
        ai_draft=ctx.get("ai_draft"),
        prior_studies=ctx.get("prior_studies"),
        existing_cases=ctx.get("existing_cases"),
    )

    active_mode = llm_mode
    mode_tag = "[rules_fallback]"
    clinical_rationale = ""

    if llm_mode == "openai" and extraction.get("finding_detected"):
        llm_out = invoke_extraction_llm(full_text, extraction)
        if llm_out is not None:
            if llm_out.finding and llm_out.finding.strip():
                extraction["finding"] = llm_out.finding.strip()
            if llm_out.location and llm_out.location.strip():
                extraction["location"] = llm_out.location.strip()
            if llm_out.next_exam and llm_out.next_exam.strip():
                extraction["next_exam"] = llm_out.next_exam.strip()
            if llm_out.action and llm_out.action.strip():
                extraction["action"] = llm_out.action.strip()

            # Safety guardrail: never downgrade deterministic Escalate/Return to radiology
            det_outcome = extraction.get("suggested_outcome")
            if det_outcome not in {"Escalate", "Return to radiology"}:
                extraction["suggested_outcome"] = llm_out.suggested_outcome

            # Safety guardrail: never clear deterministic needs_human_review
            det_review = bool(extraction.get("needs_human_review"))
            extraction["needs_human_review"] = det_review or bool(llm_out.needs_human_review)
            extraction["human_review_reasons"] = _merge_reasons(
                extraction.get("human_review_reasons") or [],
                llm_out.additional_review_reasons,
                max_extra=2,
            )
            clinical_rationale = llm_out.clinical_rationale.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    if not clinical_rationale:
        if not extraction.get("finding_detected"):
            clinical_rationale = "No actionable follow-up recommendation detected in source report."
        else:
            clinical_rationale = (
                f"Extracted {extraction.get('finding')} ({extraction.get('guideline') or 'General'}) "
                f"with suggested outcome '{extraction.get('suggested_outcome')}'."
            )
    extraction["clinical_rationale"] = clinical_rationale

    case_creation_action = extraction["case_creation_action"]
    linked_case_id = extraction.get("linked_case_id")
    next_status = "NO_CASE_NEEDED" if case_creation_action == "DO_NOT_CREATE_CASE" else "OPEN"
    due_date = _compute_due_date(extraction.get("interval"))

    return {
        "extraction": extraction,
        "case_creation_action": case_creation_action,
        "linked_case_id": linked_case_id,
        "llm_mode": active_mode,
        "status": next_status,
        "due_date": due_date,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Recommendation Extraction Agent (2A)",
                "action": f"extraction_{case_creation_action.lower()}",
                "details": (
                    f"{mode_tag} case_creation={case_creation_action}; "
                    f"finding={extraction.get('finding')}; guideline={extraction.get('guideline')}; "
                    f"needs_human_review={extraction.get('needs_human_review')}."
                ),
                "actor": "recommendation_extraction",
            }
        ],
    }


def _route_after_extraction(state: FollowUpState) -> str:
    if state.get("case_creation_action") == "DO_NOT_CREATE_CASE":
        return "end"
    return "confidence_scoring"


def confidence_scoring_node(state: FollowUpState) -> dict[str, Any]:
    """Deterministic YAML IFU-CONFIDENCE-POC-001 confidence scoring node."""
    ctx = state.get("context") or {}
    extraction = state.get("extraction") or {}

    signals = derive_confidence_signals(
        extraction=extraction,
        report=ctx.get("report"),
        order=ctx.get("order"),
        patient=ctx.get("patient"),
        ai_draft=ctx.get("ai_draft"),
        acquire_check=ctx.get("acquire_check"),
        pacs_metadata=ctx.get("pacs_metadata"),
        prior_studies=ctx.get("prior_studies"),
        signal_overrides=ctx.get("signal_overrides"),
    )

    evidence_ids: list[str] = []
    if state.get("report_id"):
        evidence_ids.append(str(state["report_id"]))
    pacs = ctx.get("pacs_metadata") or {}
    if pacs.get("sop_instance_uid"):
        evidence_ids.append(str(pacs["sop_instance_uid"]))
    elif (ctx.get("order") or {}).get("study_instance_uid"):
        evidence_ids.append(str(ctx["order"]["study_instance_uid"]))

    model_version_id = str(
        ctx.get("model_version_id")
        or (ctx.get("ai_draft") or {}).get("model")
        or state.get("llm_model")
        or get_openai_model()
    )

    confidence = score_confidence(
        signals,
        model_version_id=model_version_id,
        evidence_ids=evidence_ids,
        correlation_id=ctx.get("correlation_id"),
        component_overrides=ctx.get("component_overrides"),
    )

    return {
        "signals": signals,
        "confidence": confidence,
        "status": "PENDING_REVIEW",
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Confidence Scoring Engine",
                "action": f"scored_{confidence['confidence_band'].lower()}",
                "details": (
                    f"Score={confidence['confidence_score']} ({confidence['confidence_band']}/{confidence['ui_color']}), "
                    f"action={confidence['recommended_action']}, approval_enabled={confidence['approval_enabled']}, "
                    f"hard_stops={len(confidence['hard_stops_triggered'])}."
                ),
                "actor": "confidence_scoring",
            }
        ],
    }


def human_review_node(state: FollowUpState) -> dict[str, Any]:
    """Pause workflow via LangGraph interrupt() until clinician/admin decision gate resumes."""
    payload = {
        "thread_id": state.get("thread_id"),
        "case_id": state.get("case_id"),
        "extraction": state.get("extraction"),
        "confidence": state.get("confidence"),
        "row_version": state.get("row_version", 1),
    }
    decision_input = interrupt(payload)

    action = str(decision_input.get("action") or "approve").strip().lower()
    actor = str(decision_input.get("actor") or "admin").strip()
    actor_role = str(decision_input.get("actor_role") or "ADMIN").strip().upper()
    extraction = state.get("extraction") or {}
    suggested = str(extraction.get("suggested_outcome") or "Plan next visit")
    final_outcome = str(decision_input.get("final_outcome") or suggested).strip()

    if action == "reject" and not decision_input.get("final_outcome"):
        final_outcome = "Return to radiology"
    elif action == "escalate" and not decision_input.get("final_outcome"):
        final_outcome = "Escalate"

    outcome_changed = final_outcome != suggested
    decided_at = str(decision_input.get("reviewed_at") or _utc_now_iso())
    next_version = int(state.get("row_version") or 1) + 1

    decision_record = {
        "action": action,
        "actor": actor,
        "actor_role": actor_role,
        "suggested_outcome": suggested,
        "final_outcome": final_outcome,
        "outcome_changed": outcome_changed,
        "outcome_change_reason": decision_input.get("outcome_change_reason"),
        "decision_reason": decision_input.get("decision_reason"),
        "rejection_reason_code": decision_input.get("rejection_reason_code"),
        "escalation_reason_code": decision_input.get("escalation_reason_code"),
        "target_review_role": decision_input.get("target_review_role"),
        "clinical_resolution_note": decision_input.get("clinical_resolution_note"),
        "notes": decision_input.get("notes"),
        "decided_at": decided_at,
        "row_version": next_version,
    }

    return {
        "row_version": next_version,
        "evidence_reviewed": True,
        "evidence_reviewed_by": decision_input.get("evidence_reviewed_by") or actor,
        "evidence_reviewed_at": decision_input.get("evidence_reviewed_at") or decided_at,
        "decision_record": decision_record,
        "audit_trace": [
            {
                "timestamp": decided_at,
                "agent": "Human Decision Gate",
                "action": f"decision_{action}",
                "details": (
                    f"{actor} ({actor_role}) executed '{action}' -> final_outcome='{final_outcome}'"
                    + (f" (reason: {decision_input.get('decision_reason')})" if decision_input.get("decision_reason") else "")
                ),
                "actor": actor,
            }
        ],
    }


def followup_coordinator_node(state: FollowUpState) -> dict[str, Any]:
    """Agent 2B: Generate downstream handoff actions (Stage 5->1, 5->4, closure) after decision."""
    extraction = state.get("extraction") or {}
    confidence = state.get("confidence") or {}
    decision_record = state.get("decision_record") or {}
    ctx = state.get("context") or {}
    llm_mode = state.get("llm_mode") or detect_llm_mode()
    llm_model = state.get("llm_model") or get_openai_model()

    action = str(decision_record.get("action") or "approve").lower()
    final_outcome = str(decision_record.get("final_outcome") or "Plan next visit")

    if action == "escalate" or final_outcome == "Escalate":
        lifecycle_status = "escalated"
        handoff_stage = "Stage 5 -> Stage 4/Clinical Review"
        action_template = "clinical_review_task"
    elif action == "reject" or final_outcome == "Return to radiology":
        lifecycle_status = "awaiting_radiology"
        handoff_stage = "Stage 5 -> Stage 4 (Addendum Request)"
        action_template = "radiology_addendum_request"
    elif final_outcome == "No further action":
        lifecycle_status = "closed"
        handoff_stage = "Closed (No Further Action)"
        action_template = "closure_note"
    else:
        lifecycle_status = "scheduled"
        handoff_stage = "Stage 5 -> Stage 1 (Order & Access)"
        action_template = "create_follow_up_order"

    due_date = state.get("due_date") or _compute_due_date(extraction.get("interval"))
    order_prefill = None
    if action_template == "create_follow_up_order":
        order_prefill = {
            "source_case_id": state.get("case_id"),
            "mrn": state.get("mrn"),
            "finding": extraction.get("finding"),
            "location": extraction.get("location"),
            "recommended_exam": extraction.get("next_exam"),
            "modality": extraction.get("next_exam_modality") or "CT",
            "interval": extraction.get("interval"),
            "due_by_date": due_date,
            "guideline": extraction.get("guideline"),
        }

    coordinator_actions: dict[str, Any] = {
        "action_template": action_template,
        "handoff_stage": handoff_stage,
        "lifecycle_status": lifecycle_status,
        "due_date": due_date,
        "order_prefill": order_prefill,
        "addendum_requested": action_template == "radiology_addendum_request",
        "clinical_review_required": action_template == "clinical_review_task",
        "contact_preference": (ctx.get("patient") or {}).get("contact_preference") or "SMS",
        "reminders_scheduled": action_template == "create_follow_up_order",
    }

    active_mode = llm_mode
    mode_tag = "[rules_fallback]"
    if llm_mode == "openai":
        llm_out = invoke_coordinator_llm(extraction, confidence, decision_record, coordinator_actions)
        if llm_out is not None:
            coordinator_actions["coordinator_summary"] = llm_out.coordinator_summary.strip()
            coordinator_actions["patient_reminder_draft"] = llm_out.patient_reminder_draft.strip()
            mode_tag = f"[OpenAI {llm_model}]"
        else:
            active_mode = "rules_fallback"

    if "coordinator_summary" not in coordinator_actions:
        coordinator_actions["coordinator_summary"] = (
            f"{handoff_stage}: {action_template} created for {extraction.get('finding')} "
            f"(band={confidence.get('confidence_band')}, due={due_date or 'TBD'})."
        )
        coordinator_actions["patient_reminder_draft"] = (
            f"Reminder: Your care team recommends a follow-up {extraction.get('next_exam') or 'imaging exam'} "
            f"around {due_date or 'your scheduled interval'}."
        )

    return {
        "status": lifecycle_status,
        "due_date": due_date,
        "llm_mode": active_mode,
        "coordinator_actions": coordinator_actions,
        "audit_trace": [
            {
                "timestamp": _utc_now_iso(),
                "agent": "Follow-up Coordinator Agent (2B)",
                "action": action_template,
                "details": f"{mode_tag} {coordinator_actions['coordinator_summary']}",
                "actor": "followup_coordinator",
            }
        ],
    }


def create_sqlite_checkpointer(
    db_path: str | None = None,
) -> tuple[SqliteSaver, sqlite3.Connection]:
    """Create and initialize a thread-safe SqliteSaver checkpointer."""
    path_str = db_path or str(CHECKPOINT_DB_PATH)
    if path_str != ":memory:":
        Path(path_str).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path_str, check_same_thread=False)
    saver = SqliteSaver(conn)
    saver.setup()
    return saver, conn


def build_followup_graph(checkpointer: SqliteSaver | None = None):
    """Build and compile the Follow-Up & Close LangGraph StateGraph."""
    builder = StateGraph(FollowUpState)
    builder.add_node("recommendation_extraction", recommendation_extraction_node)
    builder.add_node("confidence_scoring", confidence_scoring_node)
    builder.add_node("human_review", human_review_node)
    builder.add_node("followup_coordinator", followup_coordinator_node)

    builder.add_edge(START, "recommendation_extraction")
    builder.add_conditional_edges(
        "recommendation_extraction",
        _route_after_extraction,
        {"confidence_scoring": "confidence_scoring", "end": END},
    )
    builder.add_edge("confidence_scoring", "human_review")
    builder.add_edge("human_review", "followup_coordinator")
    builder.add_edge("followup_coordinator", END)

    return builder.compile(checkpointer=checkpointer)


class FollowUpCloseWorkflowService:
    """Service managing compiled Follow-Up & Close LangGraph workflow and SQLite checkpointer."""

    def __init__(self, db_path: str | None = None) -> None:
        self.checkpointer, self.conn = create_sqlite_checkpointer(db_path)
        self.graph = build_followup_graph(self.checkpointer)
        self._ensure_metadata_table()

    def _ensure_metadata_table(self) -> None:
        self.conn.execute(
            """
            CREATE TABLE IF NOT EXISTS followup_status_index (
                thread_id TEXT PRIMARY KEY,
                case_id TEXT NOT NULL,
                record_id TEXT NOT NULL,
                status TEXT NOT NULL,
                row_version INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            )
            """
        )
        self.conn.commit()

    def _upsert_status(
        self,
        thread_id: str,
        case_id: str,
        record_id: str,
        status: str,
        row_version: int = 1,
    ) -> None:
        self.conn.execute(
            """
            INSERT INTO followup_status_index (thread_id, case_id, record_id, status, row_version, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(thread_id) DO UPDATE SET
                status = excluded.status,
                row_version = excluded.row_version,
                updated_at = excluded.updated_at
            """,
            (thread_id, case_id, record_id, status, row_version, _utc_now_iso()),
        )
        self.conn.commit()

    def pending_cases_count(self) -> int:
        row = self.conn.execute(
            "SELECT COUNT(*) FROM followup_status_index WHERE status = 'PENDING_REVIEW'"
        ).fetchone()
        return int(row[0]) if row else 0

    def extract_and_start(self, raw_payload: dict[str, Any]) -> dict[str, Any]:
        """Run recommendation extraction + confidence scoring and pause at human_review if case created."""
        report = raw_payload.get("report") or {}
        order = raw_payload.get("order") or {}
        patient = raw_payload.get("patient") or {}

        report_id = str(raw_payload.get("report_id") or report.get("report_id") or f"RPT-{uuid.uuid4().hex[:8]}")
        record_id = str(raw_payload.get("record_id") or order.get("record_id") or report.get("record_id") or f"REC-{uuid.uuid4().hex[:8]}")
        accession_number = str(raw_payload.get("accession_number") or order.get("accession_number") or report.get("accession_number") or f"ACC-{uuid.uuid4().hex[:8]}")
        mrn = str(raw_payload.get("mrn") or patient.get("mrn") or order.get("mrn") or "")

        tid = str(raw_payload.get("thread_id") or f"iffa-{record_id}-{uuid.uuid4().hex[:8]}")
        case_id = str(raw_payload.get("case_id") or f"IFFA-CASE-{uuid.uuid4().hex[:8].upper()}")

        llm_mode = detect_llm_mode()
        llm_model = get_openai_model()

        initial_state: FollowUpState = {
            "thread_id": tid,
            "case_id": case_id,
            "record_id": record_id,
            "report_id": report_id,
            "accession_number": accession_number,
            "mrn": mrn,
            "context": raw_payload,
            "llm_mode": llm_mode,
            "llm_model": llm_model,
            "row_version": 1,
            "evidence_reviewed": False,
            "audit_trace": [
                {
                    "timestamp": _utc_now_iso(),
                    "agent": "Follow-Up & Close Orchestrator",
                    "action": "workflow_started",
                    "details": f"Started Follow-Up & Close LangGraph pipeline ({llm_mode}:{llm_model}) for {accession_number}.",
                    "actor": "system",
                }
            ],
        }

        config = {"configurable": {"thread_id": tid}}
        result = self.graph.invoke(initial_state, config=config)

        status = result.get("status", "PENDING_REVIEW")
        row_version = int(result.get("row_version") or 1)
        self._upsert_status(tid, case_id, record_id, status, row_version)

        return {
            "thread_id": tid,
            "case_id": case_id,
            "record_id": record_id,
            "report_id": report_id,
            "accession_number": accession_number,
            "mrn": mrn,
            "status": status,
            "row_version": row_version,
            "case_creation_action": result.get("case_creation_action", "CREATE_CASE"),
            "linked_case_id": result.get("linked_case_id"),
            "llm_mode": result.get("llm_mode", llm_mode),
            "llm_model": result.get("llm_model", llm_model),
            "extraction": result.get("extraction"),
            "signals": result.get("signals"),
            "confidence": result.get("confidence"),
            "due_date": result.get("due_date"),
            "decision_record": result.get("decision_record"),
            "coordinator_actions": result.get("coordinator_actions"),
            "audit_trace": result.get("audit_trace", []),
        }

    def score_only(self, raw_payload: dict[str, Any]) -> dict[str, Any]:
        """Compute deterministic IFU-CONFIDENCE-POC-001 score without mutating graph threads."""
        signals_input = raw_payload.get("signals")
        if isinstance(signals_input, dict):
            signals = dict(signals_input)
            if isinstance(raw_payload.get("signal_overrides"), dict):
                for k, v in raw_payload["signal_overrides"].items():
                    if k == "metadata" and isinstance(v, dict) and isinstance(signals.get("metadata"), dict):
                        signals["metadata"] = {**signals["metadata"], **v}
                    else:
                        signals[k] = v
        else:
            extraction = raw_payload.get("extraction")
            if not isinstance(extraction, dict):
                extraction = extract_recommendation(
                    report=raw_payload.get("report"),
                    report_text=raw_payload.get("report_text"),
                    order=raw_payload.get("order"),
                    patient=raw_payload.get("patient"),
                    ai_draft=raw_payload.get("ai_draft"),
                    prior_studies=raw_payload.get("prior_studies"),
                )
            signals = derive_confidence_signals(
                extraction=extraction,
                report=raw_payload.get("report"),
                order=raw_payload.get("order"),
                patient=raw_payload.get("patient"),
                ai_draft=raw_payload.get("ai_draft"),
                acquire_check=raw_payload.get("acquire_check"),
                pacs_metadata=raw_payload.get("pacs_metadata"),
                prior_studies=raw_payload.get("prior_studies"),
                signal_overrides=raw_payload.get("signal_overrides"),
            )

        confidence = score_confidence(
            signals,
            model_version_id=str(raw_payload.get("model_version_id") or get_openai_model()),
            evidence_ids=list(raw_payload.get("evidence_ids") or []),
            correlation_id=raw_payload.get("correlation_id"),
            component_overrides=raw_payload.get("component_overrides"),
        )
        return {
            "signals": signals,
            "confidence": confidence,
            **confidence,
        }

    def decide(self, thread_id: str, decision_payload: dict[str, Any]) -> dict[str, Any]:
        """Validate YAML decision gates + RBAC and resume paused human_review interrupt."""
        config = {"configurable": {"thread_id": thread_id}}
        snapshot = self.graph.get_state(config)
        if not snapshot or not snapshot.values:
            raise KeyError(f"Follow-up thread '{thread_id}' not found")
        if not snapshot.next:
            current_status = snapshot.values.get("status", "COMPLETED")
            raise ValueError(
                f"Follow-up thread '{thread_id}' is already finalized ({current_status})"
            )

        values = snapshot.values
        confidence = values.get("confidence") or {}
        action = str(decision_payload.get("action") or decision_payload.get("decision") or "").strip().lower()
        current_row_version = int(values.get("row_version") or 1)
        evidence_reviewed = (
            bool(decision_payload["evidence_reviewed"])
            if decision_payload.get("evidence_reviewed") is not None
            else bool(values.get("evidence_reviewed", False))
        )

        gate = validate_decision_gate(
            action=action,
            approval_enabled=bool(confidence.get("approval_enabled", False)),
            hard_stops_triggered=confidence.get("hard_stops_triggered") or [],
            evidence_reviewed=evidence_reviewed,
            expected_row_version=decision_payload.get("expected_row_version"),
            current_row_version=current_row_version,
            actor=decision_payload.get("actor"),
            actor_role=str(decision_payload.get("actor_role") or "ADMIN"),
            decision_reason=decision_payload.get("decision_reason") or decision_payload.get("notes"),
            rejection_reason_code=decision_payload.get("rejection_reason_code"),
            escalation_reason_code=decision_payload.get("escalation_reason_code"),
            target_review_role=decision_payload.get("target_review_role"),
            clinical_resolution_note=decision_payload.get("clinical_resolution_note"),
        )

        resume_payload = {
            **decision_payload,
            "action": gate["action"],
            "actor": gate["actor"],
            "actor_role": gate["actor_role"],
            "reviewed_at": gate["reviewed_at"],
            "decision_reason": decision_payload.get("decision_reason") or decision_payload.get("notes"),
        }

        result = self.graph.invoke(Command(resume=resume_payload), config=config)
        final_status = result.get("status", "scheduled")
        next_version = int(result.get("row_version") or current_row_version + 1)
        self._upsert_status(
            thread_id,
            result.get("case_id", ""),
            result.get("record_id", ""),
            final_status,
            next_version,
        )

        return {
            "thread_id": thread_id,
            "case_id": result.get("case_id"),
            "record_id": result.get("record_id"),
            "report_id": result.get("report_id"),
            "accession_number": result.get("accession_number"),
            "mrn": result.get("mrn"),
            "status": final_status,
            "row_version": next_version,
            "llm_mode": result.get("llm_mode", detect_llm_mode()),
            "llm_model": result.get("llm_model", get_openai_model()),
            "extraction": result.get("extraction"),
            "confidence": result.get("confidence"),
            "due_date": result.get("due_date"),
            "decision_record": result.get("decision_record"),
            "coordinator_actions": result.get("coordinator_actions"),
            "audit_trace": result.get("audit_trace", []),
        }

    def close(self) -> None:
        try:
            self.conn.close()
        except Exception:
            pass
