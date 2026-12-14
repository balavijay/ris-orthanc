import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import {
  getAiDraftMapByRecordIds,
  hydrateReportRow,
  REPORT_WITH_CONTEXT_SELECT,
} from '@/lib/queries';
import type { Patient, RadiologyOrder, RadiologyReport } from '@/lib/types';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ reportId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'RADIOLOGIST', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  const { reportId } = await context.params;
  try {
    const body = (await req.json()) as { channels?: string[] };
    const channels = Array.isArray(body.channels)
      ? body.channels.map((c) => String(c).trim()).filter(Boolean)
      : [];

    if (channels.length === 0) {
      return NextResponse.json(
        { error: 'channels array is required' },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM radiology_reports WHERE report_id = ? LIMIT 1')
      .get(reportId) as RadiologyReport | undefined;

    if (!existing) {
      return NextResponse.json({ error: 'Report not found' }, { status: 404 });
    }

    const prevChannels = (existing.distributed_channels || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const mergedChannels = Array.from(new Set([...prevChannels, ...channels]));
    const ts = nowIso();

    db.prepare(
      'UPDATE radiology_reports SET distributed_channels = ?, distributed_at = ? WHERE report_id = ?'
    ).run(mergedChannels.join(', '), ts, reportId);

    const order = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(existing.record_id) as RadiologyOrder | undefined;
    const patient = order
      ? (db
          .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
          .get(order.mrn) as Patient | undefined)
      : undefined;

    if (channels.some((c) => c.toUpperCase() === 'EMR') && order) {
      emitHl7Message(db, {
        type: 'ORU^R01',
        order,
        patient: patient ?? null,
        report: existing,
        actorUsername: auth.user.username,
      });
    }

    writeAuditLog(db, {
      event_type: 'REPORT_DISTRIBUTED',
      actor_username: auth.user.username,
      record_id: existing.record_id,
      accession_number: existing.accession_number,
      study_instance_uid: order?.study_instance_uid ?? null,
      details: `Distributed report ${reportId} via channels: ${channels.join(', ')}`,
    });

    const row = db
      .prepare(`${REPORT_WITH_CONTEXT_SELECT} WHERE r.report_id = ? LIMIT 1`)
      .get(reportId) as Parameters<typeof hydrateReportRow>[0];
    const draftMap = getAiDraftMapByRecordIds(db, [existing.record_id]);

    return NextResponse.json({
      report: hydrateReportRow(row, draftMap.get(existing.record_id) ?? null),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : 'Failed to distribute report',
      },
      { status: 500 }
    );
  }
}
