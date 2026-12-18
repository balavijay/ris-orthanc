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
    const body = (await req.json().catch(() => ({}))) as {
      channel?: string;
      message?: string;
    };

    const db = getDb();
    const existing = getFollowUpCaseById(db, caseId);
    if (!existing) {
      return NextResponse.json(
        { error: `Follow-up case ${caseId} not found` },
        { status: 404 }
      );
    }

    const ts = nowIso();
    const channel = body.channel?.trim() || existing.contact_preference || 'SMS';
    const nextCount = (existing.reminders_sent ?? 0) + 1;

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
      action: 'PATIENT_REMINDER_SENT',
      actor: auth.user.username,
      details: `Reminder #${nextCount} sent via ${channel}${body.message?.trim() ? `: ${body.message.trim()}` : ''}`,
    });

    db.prepare(
      `UPDATE follow_up_cases
       SET reminders_sent = ?,
           payload_json = ?,
           updated_at = ?
       WHERE case_id = ?`
    ).run(
      nextCount,
      JSON.stringify({ ...payload, audit_trace: trace }),
      ts,
      caseId
    );

    writeAuditLog(db, {
      event_type: 'IFFA_PATIENT_REMINDER_SENT',
      actor_username: auth.user.username,
      record_id: existing.record_id,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Sent patient follow-up reminder #${nextCount} via ${channel} for case ${caseId}`,
    });

    return NextResponse.json({ case: getFollowUpCaseById(db, caseId) });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to send patient reminder',
      },
      { status: 500 }
    );
  }
}
