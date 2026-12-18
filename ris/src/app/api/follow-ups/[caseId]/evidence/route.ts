import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import { getFollowUpCaseById } from '@/lib/follow-up-client';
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
      agent: 'human_review',
      action: 'EVIDENCE_REVIEWED',
      actor: auth.user.username,
      details: `Source evidence sentence reviewed and attested by ${auth.user.username} (${auth.user.role}).`,
    });

    db.prepare(
      `UPDATE follow_up_cases
       SET evidence_reviewed = 1,
           evidence_reviewed_by = ?,
           evidence_reviewed_at = ?,
           payload_json = ?,
           updated_at = ?
       WHERE case_id = ?`
    ).run(
      auth.user.username,
      ts,
      JSON.stringify({ ...payload, audit_trace: trace }),
      ts,
      caseId
    );

    writeAuditLog(db, {
      event_type: 'IFFA_EVIDENCE_REVIEWED',
      actor_username: auth.user.username,
      record_id: existing.record_id,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Reviewed source evidence for follow-up case ${caseId} (${existing.finding})`,
    });

    const updated = getFollowUpCaseById(db, caseId);
    return NextResponse.json({ case: updated });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to mark evidence reviewed',
      },
      { status: 500 }
    );
  }
}
