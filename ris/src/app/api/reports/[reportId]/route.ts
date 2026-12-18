import { NextRequest, NextResponse } from 'next/server';
import { getAcquireCheckMapByRecordIds } from '@/lib/acquire-check-client';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import {
  completeLinkedFollowUpIfApplicable,
  extractAndStoreFollowUp,
  getFollowUpCaseByRecordId,
} from '@/lib/follow-up-client';
import { emitHl7Message } from '@/lib/hl7';
import {
  getAiDraftMapByRecordIds,
  hydrateReportRow,
  REPORT_WITH_CONTEXT_SELECT,
} from '@/lib/queries';
import type { Patient, RadiologyOrder, RadiologyReport } from '@/lib/types';
import { upsertRadiologyReport } from '../../../../../scripts/crud-operations';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ reportId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  const { reportId } = await context.params;
  const db = getDb();
  const row = db
    .prepare(`${REPORT_WITH_CONTEXT_SELECT} WHERE r.report_id = ? LIMIT 1`)
    .get(reportId) as Parameters<typeof hydrateReportRow>[0] | undefined;

  if (!row) {
    return NextResponse.json({ error: 'Report not found' }, { status: 404 });
  }

  const draftMap = getAiDraftMapByRecordIds(db, [row.record_id]);
  const acquireCheckMap = getAcquireCheckMapByRecordIds(db, [row.record_id]);
  const followUpCase = getFollowUpCaseByRecordId(db, row.record_id);

  return NextResponse.json({
    report: {
      ...hydrateReportRow(row, draftMap.get(row.record_id) ?? null),
      acquire_check: acquireCheckMap.get(row.record_id) ?? null,
      follow_up_case: followUpCase,
    },
  });
}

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

  let completedLinkedCases: unknown[] = [];
  let followUpExtraction: Record<string, unknown> | null = null;
  if (updated.report_status === 'Final') {
    try {
      completedLinkedCases = completeLinkedFollowUpIfApplicable(
        db,
        updated.record_id,
        updated.report_id,
        auth.user.username
      );
    } catch {
      // non-blocking on report sign-off
    }
    try {
      const ext = await extractAndStoreFollowUp(
        db,
        updated.report_id,
        auth.user.username
      );
      followUpExtraction = {
        ok: ext.ok,
        offline: ext.offline,
        action: ext.action ?? null,
        case_id: ext.case?.case_id ?? ext.linked_case_id ?? null,
      };
    } catch {
      // non-blocking if Project 6 is offline
    }
  }

  const row = db
    .prepare(`${REPORT_WITH_CONTEXT_SELECT} WHERE r.report_id = ? LIMIT 1`)
    .get(reportId) as Parameters<typeof hydrateReportRow>[0];
  const draftMap = getAiDraftMapByRecordIds(db, [updated.record_id]);
  const acquireCheckMap = getAcquireCheckMapByRecordIds(db, [
    updated.record_id,
  ]);
  const followUpCase = getFollowUpCaseByRecordId(db, updated.record_id);

  return NextResponse.json({
    report: {
      ...hydrateReportRow(row, draftMap.get(updated.record_id) ?? null),
      acquire_check: acquireCheckMap.get(updated.record_id) ?? null,
      follow_up_case: followUpCase,
    },
    completedLinkedCases,
    followUpExtraction,
  });
}
