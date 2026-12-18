import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  getFollowUpCaseById,
  VALID_CLOSURE_REASONS,
} from '@/lib/follow-up-client';
import type { AiScheduleAuditTraceEntry, FollowUpAgentPayload } from '@/lib/types';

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
      closure_reason?: string;
      notes?: string;
    };

    const rawReason = (body.closure_reason || '').trim();
    const matchedReason = VALID_CLOSURE_REASONS.find(
      (r) => r.toLowerCase() === rawReason.toLowerCase()
    );
    if (!matchedReason) {
      return NextResponse.json(
        {
          error: `Invalid closure_reason '${rawReason}'. Valid reasons: ${VALID_CLOSURE_REASONS.join(', ')}`,
        },
        { status: 422 }
      );
    }

    const db = getDb();
    const existing = getFollowUpCaseById(db, caseId);
    if (!existing) {
      return NextResponse.json(
        { error: `Follow-up case ${caseId} not found` },
        { status: 404 }
      );
    }

    const ts = nowIso();
    const payload: FollowUpAgentPayload = existing.payload ?? {
      audit_trace: [],
    };
    const trace: Array<string | AiScheduleAuditTraceEntry> = Array.isArray(
      payload.audit_trace
    )
      ? [...payload.audit_trace]
      : [];
    trace.push({
      timestamp: ts,
      agent: 'followup_coordinator',
      action: 'CASE_CLOSED',
      actor: auth.user.username,
      details: `Case closed with reason '${matchedReason}'${body.notes?.trim() ? `: ${body.notes.trim()}` : ''}`,
    });

    db.prepare(
      `UPDATE follow_up_cases
       SET status = 'closed',
           closure_reason = ?,
           closed_at = ?,
           overdue = 0,
           days_overdue = 0,
           row_version = row_version + 1,
           payload_json = ?,
           updated_at = ?
       WHERE case_id = ?`
    ).run(
      matchedReason,
      ts,
      JSON.stringify({ ...payload, audit_trace: trace }),
      ts,
      caseId
    );

    writeAuditLog(db, {
      event_type: 'IFFA_CASE_CLOSED',
      actor_username: auth.user.username,
      record_id: existing.record_id,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Closed follow-up case ${caseId} (reason=${matchedReason})`,
    });

    return NextResponse.json({ case: getFollowUpCaseById(db, caseId) });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to close follow-up case',
      },
      { status: 500 }
    );
  }
}
