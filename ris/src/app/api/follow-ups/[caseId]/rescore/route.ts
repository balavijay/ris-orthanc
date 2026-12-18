import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  buildExtractionContext,
  getFollowUpAgentUrl,
  getFollowUpCaseById,
} from '@/lib/follow-up-client';
import type {
  AiScheduleAuditTraceEntry,
  FollowUpAgentPayload,
  FollowUpSignalOverrides,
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
      signal_overrides?: FollowUpSignalOverrides;
    };
    const signalOverrides = body.signal_overrides || {};

    const db = getDb();
    const existing = getFollowUpCaseById(db, caseId);
    if (!existing) {
      return NextResponse.json(
        { error: `Follow-up case ${caseId} not found` },
        { status: 404 }
      );
    }

    const existingPayload: FollowUpAgentPayload = existing.payload ?? {
      audit_trace: [],
    };
    const baselineSignals =
      (existingPayload.baseline_signals as Record<string, unknown> | undefined) ||
      (existingPayload.signals as Record<string, unknown> | undefined);

    let scoreReq: Record<string, unknown>;
    if (baselineSignals) {
      scoreReq = {
        signals: baselineSignals,
        signal_overrides: signalOverrides,
        model_version_id: existing.model_version_id || 'gpt-5',
        evidence_ids: existing.evidence_ids || [],
        correlation_id: existing.correlation_id || undefined,
      };
    } else {
      const ctx = existing.report_id
        ? await buildExtractionContext(db, existing.report_id)
        : null;
      scoreReq = {
        ...(ctx
          ? {
              report: { ...ctx.report, mrn: ctx.order.mrn },
              order: {
                ...ctx.order,
                facility_code: ctx.encounter?.facility_code ?? null,
              },
              patient: ctx.patient,
              ai_draft: ctx.ai_draft,
              acquire_check: ctx.acquire_check,
              pacs_metadata: ctx.pacs_metadata,
              prior_studies: ctx.prior_studies,
            }
          : {}),
        extraction: {
          finding_detected: true,
          finding: existing.finding,
          location: existing.location || 'Unspecified',
          size: { value: existing.size_value, unit: existing.size_unit },
          next_exam: existing.next_exam,
          interval: {
            value: existing.interval_value,
            unit: existing.interval_unit,
          },
          guideline: existing.guideline,
          needs_human_review: existing.needs_human_review === 1,
          evidence_span: {
            start: existing.evidence_start ?? 0,
            end: existing.evidence_end ?? 0,
            text: existing.evidence_sentence || '',
          },
        },
        signal_overrides: signalOverrides,
        model_version_id: existing.model_version_id || 'gpt-5',
        evidence_ids: existing.evidence_ids || [],
        correlation_id: existing.correlation_id || undefined,
      };
    }

    const url = getFollowUpAgentUrl();
    let res: Response;
    try {
      res = await fetch(`${url}/api/v1/follow-ups/score`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scoreReq),
        signal: AbortSignal.timeout(10000),
        cache: 'no-store',
      });
    } catch (err) {
      return NextResponse.json(
        {
          offline: true,
          error:
            err instanceof Error
              ? err.message
              : 'Follow-Up & Close Agent (:8092) unreachable',
        },
        { status: 503 }
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return NextResponse.json(
        { error: `Scoring failed (HTTP ${res.status}): ${text}` },
        { status: 502 }
      );
    }

    const scoreData = (await res.json()) as Record<string, unknown>;
    const confidence =
      (scoreData.confidence as Record<string, unknown> | undefined) || scoreData;

    const hardStops = Array.isArray(confidence.hard_stops_triggered)
      ? confidence.hard_stops_triggered
      : [];
    const penalties = Array.isArray(confidence.penalties_applied)
      ? confidence.penalties_applied
      : [];
    const componentScores =
      (confidence.component_scores as Record<string, unknown> | undefined) ||
      existing.component_scores;
    const confidenceBand = String(
      confidence.confidence_band || existing.confidence_band
    ).toUpperCase();
    const approvalEnabled =
      confidence.approval_enabled === true && hardStops.length === 0 ? 1 : 0;

    let nextStatus: FollowUpStatus = existing.status;
    if (existing.status === 'open' || existing.status === 'escalated') {
      nextStatus =
        confidenceBand === 'VERY_LOW' || hardStops.length > 0
          ? 'escalated'
          : 'open';
    }

    const ts = nowIso();
    const trace: Array<string | AiScheduleAuditTraceEntry> = Array.isArray(
      existingPayload.audit_trace
    )
      ? [...existingPayload.audit_trace]
      : [];
    trace.push({
      timestamp: ts,
      agent: 'Confidence Scoring Engine',
      action: 'RESCORED',
      actor: auth.user.username,
      details: `Re-scored with signal overrides -> score=${confidence.confidence_score} (${confidenceBand}/${confidence.ui_color}), approval_enabled=${approvalEnabled === 1}, hard_stops=${hardStops.length}.`,
    });

    const updatedPayload: FollowUpAgentPayload = {
      ...existingPayload,
      rescored: true,
      ...(baselineSignals ? { baseline_signals: baselineSignals } : {}),
      signals: (scoreData.signals as Record<string, unknown>) || existingPayload.signals,
      signal_overrides: signalOverrides,
      confidence,
      audit_trace: trace,
    };

    db.prepare(
      `UPDATE follow_up_cases
       SET row_version = row_version + 1,
           confidence_score = ?,
           confidence_band = ?,
           component_scores_json = ?,
           penalties_applied_json = ?,
           hard_stops_triggered_json = ?,
           recommended_workflow_action = ?,
           approval_enabled = ?,
           model_version_id = ?,
           ruleset_id = ?,
           ruleset_version = ?,
           evidence_ids_json = ?,
           calculation_timestamp = ?,
           correlation_id = ?,
           case_priority = ?,
           ui_color = ?,
           status = ?,
           payload_json = ?,
           updated_at = ?
       WHERE case_id = ?`
    ).run(
      Number(confidence.confidence_score ?? 0),
      confidenceBand,
      JSON.stringify(componentScores),
      JSON.stringify(penalties),
      JSON.stringify(hardStops),
      String(confidence.recommended_action || 'ESCALATE'),
      approvalEnabled,
      typeof confidence.model_version_id === 'string'
        ? confidence.model_version_id
        : existing.model_version_id,
      typeof confidence.ruleset_id === 'string'
        ? confidence.ruleset_id
        : existing.ruleset_id,
      typeof confidence.ruleset_version === 'string'
        ? confidence.ruleset_version
        : existing.ruleset_version,
      JSON.stringify(
        Array.isArray(confidence.evidence_ids)
          ? confidence.evidence_ids
          : existing.evidence_ids
      ),
      typeof confidence.calculation_timestamp === 'string'
        ? confidence.calculation_timestamp
        : ts,
      typeof confidence.correlation_id === 'string'
        ? confidence.correlation_id
        : existing.correlation_id,
      typeof confidence.case_priority === 'string'
        ? confidence.case_priority
        : existing.case_priority,
      typeof confidence.ui_color === 'string'
        ? confidence.ui_color
        : existing.ui_color,
      nextStatus,
      JSON.stringify(updatedPayload),
      ts,
      caseId
    );

    writeAuditLog(db, {
      event_type: 'IFFA_CASE_RESCORED',
      actor_username: auth.user.username,
      record_id: existing.record_id,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Re-scored follow-up case ${caseId} -> score=${confidence.confidence_score}, band=${confidenceBand}, approval_enabled=${approvalEnabled === 1}`,
    });

    const updated = getFollowUpCaseById(db, caseId);
    return NextResponse.json({ case: updated, confidence });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to re-score follow-up case',
      },
      { status: 500 }
    );
  }
}
