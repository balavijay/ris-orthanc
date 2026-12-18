import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  executePlanNextVisitHandoff,
  getFollowUpCaseById,
  normalizeOutcome,
  sendDecisionToAgent,
  validateFollowUpDecisionLocal,
} from '@/lib/follow-up-client';
import type {
  AiScheduleAuditTraceEntry,
  FollowUpAgentPayload,
  FollowUpOutcome,
  FollowUpStatus,
} from '@/lib/types';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ caseId: string }> }
) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
    'RADIOLOGIST',
    'DOCTOR',
  ]);
  if ('response' in auth) return auth.response;

  try {
    const { caseId } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      decision?: string;
      final_outcome?: string;
      expected_row_version?: number;
      decision_reason?: string;
      outcome_change_reason?: string;
      rejection_reason_code?: string;
      escalation_reason_code?: string;
      target_review_role?: string;
      clinical_resolution_note?: string;
      review_duration_ms?: number;
    };

    const action = (body.action || body.decision || '').trim().toLowerCase();
    const db = getDb();
    const existing = getFollowUpCaseById(db, caseId);

    if (!existing) {
      return NextResponse.json(
        { error: `Follow-up case ${caseId} not found` },
        { status: 404 }
      );
    }

    const validation = validateFollowUpDecisionLocal({
      caseRow: existing,
      action,
      actor: auth.user.username,
      actorRole: auth.user.role,
      expectedRowVersion: body.expected_row_version,
      decisionReason: body.decision_reason,
      rejectionReasonCode: body.rejection_reason_code,
      escalationReasonCode: body.escalation_reason_code,
      targetReviewRole: body.target_review_role,
      clinicalResolutionNote: body.clinical_resolution_note,
    });

    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.error },
        { status: validation.statusCode }
      );
    }

    const existingPayload: FollowUpAgentPayload = existing.payload ?? {
      audit_trace: [],
    };
    const wasRescored = Boolean(existingPayload.rescored);

    let defaultOutcome: FollowUpOutcome = normalizeOutcome(
      existing.suggested_outcome,
      'Plan next visit'
    );
    if (validation.action === 'reject') {
      defaultOutcome = 'Return to radiology';
    } else if (validation.action === 'escalate') {
      defaultOutcome = 'Escalate';
    }
    const finalOutcome: FollowUpOutcome = normalizeOutcome(
      body.final_outcome,
      defaultOutcome
    );

    // Call Project 6 (:8092) when online and thread has not diverged via local rescore
    let agentDecision: Awaited<ReturnType<typeof sendDecisionToAgent>> | null =
      null;
    if (existing.thread_id && !wasRescored) {
      agentDecision = await sendDecisionToAgent(existing.thread_id, {
        action: validation.action,
        actor: auth.user.username,
        actor_role: auth.user.role,
        final_outcome: finalOutcome,
        evidence_reviewed: existing.evidence_reviewed === 1,
        decision_reason: body.decision_reason ?? null,
        outcome_change_reason: body.outcome_change_reason ?? null,
        rejection_reason_code: body.rejection_reason_code ?? null,
        escalation_reason_code: body.escalation_reason_code ?? null,
        target_review_role: body.target_review_role ?? null,
        clinical_resolution_note: body.clinical_resolution_note ?? null,
      });

      // Surface genuine gate errors from :8092 (403/409/422), while falling back gracefully on 404 (demo-seed) or offline
      if (
        !agentDecision.ok &&
        !agentDecision.offline &&
        agentDecision.statusCode &&
        [403, 409, 422].includes(agentDecision.statusCode)
      ) {
        return NextResponse.json(
          { error: agentDecision.error || 'Decision blocked by agent gate' },
          { status: agentDecision.statusCode }
        );
      }
    }

    const ts = nowIso();
    let nextStatus: FollowUpStatus = existing.status;
    let ownerRole = existing.owner_role;
    let ownerName = existing.owner_name;
    let addendumRequested = existing.addendum_requested;
    let addendumRequestNote = existing.addendum_request_note;
    let closureReason = existing.closure_reason;
    let closedAt = existing.closed_at;
    let overdue = existing.overdue;
    let daysOverdue = existing.days_overdue;
    let escalationLevel = existing.escalation_level;
    let handoff: Awaited<ReturnType<typeof executePlanNextVisitHandoff>> | null =
      null;

    if (validation.action === 'escalate') {
      nextStatus = 'escalated';
      ownerRole = body.target_review_role?.trim() || 'RADIOLOGIST';
      ownerName =
        ownerRole === 'DOCTOR' ? 'Dr. Marcus Vance' : 'Dr. Elena Rostova';
      escalationLevel = Math.max(escalationLevel, 1);
    } else if (
      validation.action === 'reject' &&
      finalOutcome === 'Return to radiology'
    ) {
      nextStatus = 'awaiting_radiology';
      addendumRequested = 1;
      addendumRequestNote =
        body.decision_reason?.trim() ||
        `Rejected (${body.rejection_reason_code || 'REVIEW'}): addendum requested from radiology`;
      ownerRole = 'RADIOLOGIST';
      ownerName = 'Dr. Elena Rostova';
    } else if (finalOutcome === 'Plan next visit') {
      handoff = await executePlanNextVisitHandoff(
        db,
        existing,
        auth.user.username
      );
      nextStatus = 'scheduled';
      ownerRole = 'SCHEDULING_COORDINATOR';
      ownerName = 'Follow-up Coordinator';
    } else if (finalOutcome === 'Return to radiology') {
      nextStatus = 'awaiting_radiology';
      addendumRequested = 1;
      addendumRequestNote =
        body.decision_reason?.trim() ||
        body.clinical_resolution_note?.trim() ||
        'Clarification / addendum requested from radiology (Stage 5 -> 4)';
      ownerRole = 'RADIOLOGIST';
      ownerName = 'Dr. Elena Rostova';
      writeAuditLog(db, {
        event_type: 'IFFA_ADDENDUM_REQUESTED',
        actor_username: auth.user.username,
        record_id: existing.record_id,
        accession_number: existing.accession_number,
        study_instance_uid: existing.study_instance_uid,
        details: `Stage 5->4 addendum requested for ${existing.report_id || existing.record_id}: ${addendumRequestNote}`,
      });
    } else if (finalOutcome === 'Escalate') {
      nextStatus = 'escalated';
      ownerRole = body.target_review_role?.trim() || 'RADIOLOGIST';
      ownerName =
        ownerRole === 'DOCTOR' ? 'Dr. Marcus Vance' : 'Dr. Elena Rostova';
      escalationLevel = Math.max(escalationLevel, 1);
    } else if (finalOutcome === 'No further action') {
      nextStatus = 'closed';
      closureReason =
        body.decision_reason?.trim() ||
        body.clinical_resolution_note?.trim() ||
        'No further action required';
      closedAt = ts;
      overdue = 0;
      daysOverdue = 0;
    }

    const trace: Array<string | AiScheduleAuditTraceEntry> = Array.isArray(
      existingPayload.audit_trace
    )
      ? [...existingPayload.audit_trace]
      : [];

    if (
      agentDecision?.ok &&
      agentDecision.data &&
      Array.isArray(agentDecision.data.audit_trace)
    ) {
      trace.splice(
        0,
        trace.length,
        ...(agentDecision.data.audit_trace as Array<
          string | AiScheduleAuditTraceEntry
        >)
      );
    } else {
      trace.push({
        timestamp: ts,
        agent:
          validation.action === 'clinical_resolve'
            ? 'clinical_resolution'
            : 'human_review',
        action: validation.action.toUpperCase(),
        actor: auth.user.username,
        details: `${validation.action} -> ${finalOutcome} by ${auth.user.username} (${auth.user.role})${body.decision_reason || body.clinical_resolution_note ? `: ${body.decision_reason || body.clinical_resolution_note}` : ''}`,
      });
    }

    const decisionRecord = {
      action: validation.action,
      actor: auth.user.username,
      actor_role: auth.user.role,
      suggested_outcome: existing.suggested_outcome,
      final_outcome: finalOutcome,
      outcome_changed: finalOutcome !== existing.suggested_outcome,
      outcome_change_reason: body.outcome_change_reason?.trim() || null,
      decision_reason: body.decision_reason?.trim() || null,
      rejection_reason_code: body.rejection_reason_code?.trim() || null,
      escalation_reason_code: body.escalation_reason_code?.trim() || null,
      target_review_role: body.target_review_role?.trim() || null,
      clinical_resolution_note: body.clinical_resolution_note?.trim() || null,
      decided_at: ts,
    };

    const updatedPayload: FollowUpAgentPayload = {
      ...existingPayload,
      decision_record: decisionRecord,
      ...(agentDecision?.ok && agentDecision.data?.coordinator_actions
        ? {
            coordinator_actions: agentDecision.data
              .coordinator_actions as Record<string, unknown>,
          }
        : {}),
      audit_trace: trace,
    };

    db.prepare(
      `UPDATE follow_up_cases
       SET row_version = row_version + 1,
           final_outcome = ?,
           decision_action = ?,
           decided_by = ?,
           decided_role = ?,
           decided_at = ?,
           decision_reason = ?,
           outcome_change_reason = ?,
           rejection_reason_code = ?,
           escalation_reason_code = ?,
           target_review_role = ?,
           addendum_requested = ?,
           addendum_request_note = ?,
           status = ?,
           owner_role = ?,
           owner_name = ?,
           overdue = ?,
           days_overdue = ?,
           escalation_level = ?,
           closure_reason = ?,
           closed_at = ?,
           review_duration_ms = COALESCE(?, review_duration_ms),
           payload_json = ?,
           updated_at = ?
       WHERE case_id = ?`
    ).run(
      finalOutcome,
      validation.action,
      auth.user.username,
      auth.user.role,
      ts,
      body.decision_reason?.trim() ||
        body.clinical_resolution_note?.trim() ||
        null,
      body.outcome_change_reason?.trim() || null,
      body.rejection_reason_code?.trim() || null,
      body.escalation_reason_code?.trim() || null,
      body.target_review_role?.trim() || null,
      addendumRequested,
      addendumRequestNote,
      nextStatus,
      ownerRole,
      ownerName,
      overdue,
      daysOverdue,
      escalationLevel,
      closureReason,
      closedAt,
      typeof body.review_duration_ms === 'number'
        ? Math.round(body.review_duration_ms)
        : null,
      JSON.stringify(updatedPayload),
      ts,
      caseId
    );

    writeAuditLog(db, {
      event_type:
        validation.action === 'clinical_resolve'
          ? 'IFFA_CLINICAL_RESOLUTION'
          : 'IFFA_CASE_DECISION',
      actor_username: auth.user.username,
      record_id: existing.record_id,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Follow-up case ${caseId} decision '${validation.action}' -> '${finalOutcome}' (status=${nextStatus}) by ${auth.user.username} (${auth.user.role})`,
    });

    const updated = getFollowUpCaseById(db, caseId);
    return NextResponse.json({
      case: updated,
      handoff,
      agentDecision,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to process follow-up decision',
      },
      { status: 500 }
    );
  }
}
