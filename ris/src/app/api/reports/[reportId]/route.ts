import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { hydrateReportRow, REPORT_WITH_CONTEXT_SELECT } from '@/lib/queries';
import type { RadiologyReport } from '@/lib/types';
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

  const row = db
    .prepare(`${REPORT_WITH_CONTEXT_SELECT} WHERE r.report_id = ? LIMIT 1`)
    .get(reportId) as Parameters<typeof hydrateReportRow>[0];

  return NextResponse.json({ report: hydrateReportRow(row) });
}
