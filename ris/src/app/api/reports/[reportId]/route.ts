import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import {
  getAiDraftMapByRecordIds,
  hydrateReportRow,
  REPORT_WITH_CONTEXT_SELECT,
} from '@/lib/queries';
import type { Patient, RadiologyOrder, RadiologyReport } from '@/lib/types';
import { upsertRadiologyReport } from '../../../../../scripts/crud-operations';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ reportId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  const { reportId } = await context.params;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM radiology_reports WHERE report_id = ?')
    .get(reportId) as RadiologyReport | undefined;

  if (!existing) {
    return NextResponse.json({ error: 'Report not found' }, { status: 404 });
  }

  const body = (await req.json()) as {
    clinical_history?: string;
    technique?: string;
    findings?: string;
    impression?: string;
    critical_finding_flag?: boolean | number;
    report_status?: 'Draft' | 'Preliminary' | 'Final';
    ai_assisted?: boolean | number;
  };

  const updated = upsertRadiologyReport(
    {
      report_id: reportId,
      record_id: existing.record_id,
      radiologist_id: auth.user.provider_or_tech_id || existing.radiologist_id,
      radiologist_name: auth.user.full_name || existing.radiologist_name,
      clinical_history: body.clinical_history,
      technique: body.technique,
      findings: body.findings,
      impression: body.impression,
      critical_finding_flag: body.critical_finding_flag,
      report_status: body.report_status,
      ai_assisted: body.ai_assisted,
      actor_username: auth.user.username,
    },
    db
  );

  if (!updated) {
    return NextResponse.json(
      { error: 'Associated order not found' },
      { status: 404 }
    );
  }

  if (
    updated.report_status === 'Preliminary' ||
    updated.report_status === 'Final'
  ) {
    const order = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(updated.record_id) as RadiologyOrder | undefined;
    const patient = order
      ? (db
          .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
          .get(order.mrn) as Patient | undefined)
      : undefined;
    if (order) {
      emitHl7Message(db, {
        type: 'ORU^R01',
        order,
        patient: patient ?? null,
        report: updated,
        actorUsername: auth.user.username,
      });
    }
  }

  const row = db
    .prepare(`${REPORT_WITH_CONTEXT_SELECT} WHERE r.report_id = ? LIMIT 1`)
    .get(reportId) as Parameters<typeof hydrateReportRow>[0];
  const draftMap = getAiDraftMapByRecordIds(db, [updated.record_id]);

  return NextResponse.json({
    report: hydrateReportRow(row, draftMap.get(updated.record_id) ?? null),
  });
}
