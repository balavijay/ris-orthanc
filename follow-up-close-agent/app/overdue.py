"""Agent 2C Overdue Escalation evaluator for Follow-Up & Close Agent."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

STANDARD_GRACE_DAYS = 3
STANDARD_REMINDER_POINTS_DAYS = (0, 7, 14)
URGENT_REMINDER_POINTS_DAYS = (0, 1, 2)

ESCALATION_CHAIN = {
    1: "Coordinator",
    2: "Referring Provider",
    3: "Department Lead / Quality Team",
}

VALID_CLOSURE_REASONS = (
    "Deceased",
    "Moved",
    "Declined",
    "Care transferred",
)


def _parse_date(raw: str | None) -> date | None:
    if not raw or not str(raw).strip():
        return None
    text = str(raw).strip()[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def validate_closure_reason(reason: str | None) -> str:
    """Validate and normalize patient-status closure reason."""
    cleaned = str(reason or "").strip()
    lookup = {r.lower(): r for r in VALID_CLOSURE_REASONS}
    if cleaned.lower() not in lookup:
        raise ValueError(
            f"Invalid closure reason '{reason}'. Valid reasons: {', '.join(VALID_CLOSURE_REASONS)}."
        )
    return lookup[cleaned.lower()]


def evaluate_overdue_case(
    case: dict[str, Any],
    as_of_date: str | date | None = None,
) -> dict[str, Any]:
    """Evaluate overdue status, reminder milestones, and 3-tier escalation level."""
    case_id = str(case.get("case_id") or case.get("thread_id") or "CASE-UNKNOWN")
    status = str(case.get("status") or "open").strip().lower()
    urgent_flag = bool(case.get("urgent_flag"))
    due_date_raw = case.get("due_date")
    closure_reason = str(case.get("closure_reason") or "").strip()

    if isinstance(as_of_date, date):
        ref_date = as_of_date
    elif isinstance(as_of_date, str) and as_of_date.strip():
        ref_date = _parse_date(as_of_date) or datetime.now(timezone.utc).date()
    else:
        ref_date = datetime.now(timezone.utc).date()

    # Completed or closed cases never escalate
    if status in {"completed", "closed"} or closure_reason:
        return {
            "case_id": case_id,
            "as_of_date": ref_date.isoformat(),
            "due_date": due_date_raw,
            "urgent_flag": urgent_flag,
            "overdue": False,
            "in_grace_period": False,
            "days_overdue": 0,
            "escalation_level": 0,
            "escalated_to": None,
            "reminder_due": False,
            "reminder_milestone": None,
            "recommended_status": status,
            "reason": "Case is already completed or closed.",
        }

    due_dt = _parse_date(due_date_raw)
    if due_dt is None:
        return {
            "case_id": case_id,
            "as_of_date": ref_date.isoformat(),
            "due_date": None,
            "urgent_flag": urgent_flag,
            "overdue": False,
            "in_grace_period": False,
            "days_overdue": 0,
            "escalation_level": 0,
            "escalated_to": None,
            "reminder_due": False,
            "reminder_milestone": None,
            "recommended_status": status,
            "reason": "No due_date recorded on case.",
        }

    delta_days = (ref_date - due_dt).days
    days_overdue = max(0, delta_days)

    if urgent_flag:
        in_grace = False
        is_overdue = delta_days >= 0
        if delta_days < 0:
            level = 0
        elif delta_days == 0:
            level = 1
        elif delta_days == 1:
            level = 2
        else:
            level = 3

        reminder_milestone = None
        if delta_days >= 2:
            reminder_milestone = "urgent_+2d"
        elif delta_days == 1:
            reminder_milestone = "urgent_+1d"
        elif delta_days == 0:
            reminder_milestone = "urgent_due_date"
    else:
        in_grace = 1 <= delta_days <= STANDARD_GRACE_DAYS
        is_overdue = delta_days > STANDARD_GRACE_DAYS
        if delta_days <= STANDARD_GRACE_DAYS:
            level = 0
        elif delta_days < 7:
            level = 1
        elif delta_days < 14:
            level = 2
        else:
            level = 3

        reminder_milestone = None
        if delta_days >= 14:
            reminder_milestone = "+14d"
        elif delta_days >= 7:
            reminder_milestone = "+7d"
        elif delta_days >= 0:
            reminder_milestone = "due_date"

    escalated_to = ESCALATION_CHAIN.get(level)
    tier_name = f"Tier {level} - {escalated_to}" if escalated_to else "None"
    target_role = (
        "SCHEDULING_COORDINATOR"
        if level == 1
        else "DOCTOR"
        if level == 2
        else "ADMIN"
        if level == 3
        else None
    )
    recommended_status = "escalated" if level >= 2 or is_overdue else status

    if is_overdue:
        reason = (
            f"Case is {days_overdue} day(s) past due ({due_dt.isoformat()}); "
            f"Tier {level} escalation -> {escalated_to}."
        )
    elif in_grace:
        reason = (
            f"Within {STANDARD_GRACE_DAYS}-day standard grace period ({days_overdue} day(s) past due)."
        )
    elif delta_days == 0 and not urgent_flag:
        reason = f"Due today ({due_dt.isoformat()}); initial due-date reminder window."
    else:
        reason = f"On track; {-delta_days} day(s) remaining until due date ({due_dt.isoformat()})."

    return {
        "case_id": case_id,
        "as_of_date": ref_date.isoformat(),
        "due_date": due_dt.isoformat(),
        "urgent_flag": urgent_flag,
        "overdue": is_overdue,
        "in_grace_period": in_grace,
        "days_overdue": days_overdue,
        "escalation_level": level,
        "escalated_to": escalated_to,
        "tier_name": tier_name,
        "target_role": target_role,
        "reminder_due": reminder_milestone is not None,
        "reminder_milestone": reminder_milestone,
        "recommended_status": recommended_status,
        "reason": reason,
    }


def evaluate_overdue_batch(
    cases: list[dict[str, Any]],
    as_of_date: str | date | None = None,
) -> dict[str, Any]:
    """Evaluate a list of open/scheduled follow-up cases and summarize overdue escalations."""
    results = [evaluate_overdue_case(c, as_of_date=as_of_date) for c in cases]
    overdue_count = sum(1 for r in results if r["overdue"])
    escalated_count = sum(1 for r in results if r["escalation_level"] >= 1)
    return {
        "as_of_date": (
            as_of_date.isoformat()
            if isinstance(as_of_date, date)
            else (as_of_date or datetime.now(timezone.utc).date().isoformat())
        ),
        "total_evaluated": len(results),
        "overdue_count": overdue_count,
        "escalated_count": escalated_count,
        "results": results,
    }
