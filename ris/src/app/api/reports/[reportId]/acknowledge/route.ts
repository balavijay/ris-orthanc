import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  getAiDraftMapByRecordIds,
  hydrateReportRow,
  REPORT_WITH_CONTEXT_SELECT,
} from '@/lib/queries';
import type { RadiologyOrder, RadiologyReport } from '@/lib/types';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ reportId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'RADIOLOGIST', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  const { reportId } = await context.params;
  const db = getDb();

  const existing = db
    .prepare('SELECT * FROM radiology_reports WHERE report_id = ? LIMIT 1')
    .get(reportId) as RadiologyReport | undefined;

  if (!existing) {
    return NextResponse.json({ error: 'Report not found' }, { status: 404 });
  }

  const ts = nowIso();
  const ackBy = auth.user.full_name || auth.user.username;

  db.prepare(
    `UPDATE radiology_reports
     SET critical_acknowledged = 1,
         critical_ack_by = ?,
         critical_ack_at = ?
     WHERE report_id = ?`
  ).run(ackBy, ts, reportId);

  const order = db
    .prepare('SELECT study_instance_uid FROM radiology_orders WHERE record_id = ? LIMIT 1')
    .get(existing.record_id) as Pick<RadiologyOrder, 'study_instance_uid'> | undefined;

  writeAuditLog(db, {
    event_type: 'CRITICAL_RESULT_ACK',
    actor_username: auth.user.username,
    record_id: existing.record_id,
    accession_number: existing.accession_number,
    study_instance_uid: order?.study_instance_uid ?? null,
    details: `Critical finding in ${reportId} (${existing.accession_number}) acknowledged by ${ackBy}`,
  });

  const row = db
    .prepare(`${REPORT_WITH_CONTEXT_SELECT} WHERE r.report_id = ? LIMIT 1`)
    .get(reportId) as Parameters<typeof hydrateReportRow>[0];
  const draftMap = getAiDraftMapByRecordIds(db, [existing.record_id]);

  return NextResponse.json({
    report: hydrateReportRow(row, draftMap.get(existing.record_id) ?? null),
  });
}
