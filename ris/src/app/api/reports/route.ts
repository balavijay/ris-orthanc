import { NextRequest, NextResponse } from 'next/server';
import { getAcquireCheckMapByRecordIds } from '@/lib/acquire-check-client';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import {
  completeLinkedFollowUpIfApplicable,
  extractAndStoreFollowUp,
  getFollowUpCaseByRecordId,
  getFollowUpCaseMapByRecordIds,
} from '@/lib/follow-up-client';
import { emitHl7Message } from '@/lib/hl7';
import {
  getAiDraftMapByRecordIds,
  hydrateOrderRow,
  hydrateReportRow,
  ORDER_WITH_CONTEXT_SELECT,
  REPORT_WITH_CONTEXT_SELECT,
} from '@/lib/queries';
import type { Patient, RadiologyOrder } from '@/lib/types';
import { upsertRadiologyReport } from '../../../../scripts/crud-operations';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const status = searchParams.get('status')?.trim() || '';
  const critical = searchParams.get('critical')?.trim() || '';
  const modality = searchParams.get('modality')?.trim() || '';
  const search = searchParams.get('search')?.trim() || '';

  const db = getDb();
  const reportConds: string[] = [];
  const reportParams: unknown[] = [];

  if (status && status !== 'ALL' && status !== 'Pending') {
    reportConds.push('r.report_status = ?');
    reportParams.push(status);
  }
  if (critical === 'true' || critical === '1') {
    reportConds.push('r.critical_finding_flag = 1');
  }
  if (modality && modality !== 'ALL') {
    reportConds.push('o.modality = ?');
    reportParams.push(modality);
  }
  if (search) {
    const like = `%${search}%`;
    reportConds.push(
      `(r.report_id LIKE ? OR o.accession_number LIKE ? OR o.mrn LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR o.requested_procedure_description LIKE ?)`
    );
    reportParams.push(like, like, like, like, like, like);
  }

  const reportWhere =
    reportConds.length > 0 ? `WHERE ${reportConds.join(' AND ')}` : '';

  const rawReports =
    status === 'Pending'
      ? []
      : (db
          .prepare(`
            ${REPORT_WITH_CONTEXT_SELECT}
            ${reportWhere}
            ORDER BY
              r.critical_finding_flag DESC,
              CASE r.report_status
                WHEN 'Draft' THEN 1
                WHEN 'Preliminary' THEN 2
                ELSE 3
              END ASC,
              o.order_date_time DESC
          `)
          .all(...reportParams) as Parameters<typeof hydrateReportRow>[0][]);

  const pendingConds: string[] = [
    "o.order_status IN ('Completed', 'In Progress')",
    'r.report_id IS NULL',
  ];
  const pendingParams: unknown[] = [];
  if (modality && modality !== 'ALL') {
    pendingConds.push('o.modality = ?');
    pendingParams.push(modality);
  }
  if (search) {
    const like = `%${search}%`;
    pendingConds.push(
      `(o.accession_number LIKE ? OR o.mrn LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR o.requested_procedure_description LIKE ?)`
    );
    pendingParams.push(like, like, like, like, like);
  }

  const rawPendingOrders =
    status && status !== 'ALL' && status !== 'Pending'
      ? []
      : critical === 'true' || critical === '1'
        ? []
        : (db
            .prepare(`
              ${ORDER_WITH_CONTEXT_SELECT}
              WHERE ${pendingConds.join(' AND ')}
              ORDER BY
                CASE o.priority WHEN 'STAT' THEN 1 WHEN 'Urgent' THEN 2 ELSE 3 END ASC,
                o.order_date_time DESC
            `)
            .all(...pendingParams) as Parameters<typeof hydrateOrderRow>[0][]);

  const recordIds = Array.from(
    new Set([
      ...rawReports.map((r) => r.record_id),
      ...rawPendingOrders.map((o) => o.record_id),
    ])
  );
  const draftMap = getAiDraftMapByRecordIds(db, recordIds);
  const acquireCheckMap = getAcquireCheckMapByRecordIds(db, recordIds);
  const followUpMap = getFollowUpCaseMapByRecordIds(db, recordIds);

  const reports = rawReports.map((r) => ({
    ...hydrateReportRow(r, draftMap.get(r.record_id) ?? null),
    acquire_check: acquireCheckMap.get(r.record_id) ?? null,
    follow_up_case: followUpMap.get(r.record_id) ?? null,
  }));
  const pendingOrders = rawPendingOrders.map((o) => ({
    ...hydrateOrderRow(o),
    ai_draft: draftMap.get(o.record_id) ?? null,
    acquire_check: acquireCheckMap.get(o.record_id) ?? null,
  }));

  return NextResponse.json({
    reports,
    pendingOrders,
    counts: {
      totalReports: reports.length,
      pendingCount: pendingOrders.length,
      preliminaryCount: reports.filter((r) => r.report_status === 'Preliminary')
        .length,
      finalCount: reports.filter((r) => r.report_status === 'Final').length,
      criticalCount: reports.filter((r) => r.critical_finding_flag === 1).length,
    },
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      record_id?: string;
      clinical_history?: string;
      technique?: string;
      findings?: string;
      impression?: string;
      critical_finding_flag?: boolean | number;
      report_status?: 'Draft' | 'Preliminary' | 'Final';
      ai_assisted?: boolean | number;
    };

    if (!body.record_id?.trim()) {
      return NextResponse.json(
        { error: 'record_id is required' },
        { status: 400 }
      );
    }

    const db = getDb();
    const report = upsertRadiologyReport(
      {
        record_id: body.record_id.trim(),
        radiologist_id: auth.user.provider_or_tech_id || 'RAD-901',
        radiologist_name: auth.user.full_name,
        clinical_history: body.clinical_history,
        technique: body.technique,
        findings: body.findings,
        impression: body.impression,
        critical_finding_flag: body.critical_finding_flag,
        report_status: body.report_status || 'Draft',
        ai_assisted: body.ai_assisted,
        actor_username: auth.user.username,
      },
      db
    );

    if (!report) {
      return NextResponse.json(
        { error: `Order ${body.record_id} not found` },
        { status: 404 }
      );
    }

    if (
      report.report_status === 'Preliminary' ||
      report.report_status === 'Final'
    ) {
      const order = db
        .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
        .get(report.record_id) as RadiologyOrder | undefined;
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
          report,
          actorUsername: auth.user.username,
        });
      }
    }

    let completedLinkedCases: unknown[] = [];
    let followUpExtraction: Record<string, unknown> | null = null;
    if (report.report_status === 'Final') {
      try {
        completedLinkedCases = completeLinkedFollowUpIfApplicable(
          db,
          report.record_id,
          report.report_id,
          auth.user.username
        );
      } catch {
        // non-blocking on report sign-off
      }
      try {
        const ext = await extractAndStoreFollowUp(
          db,
          report.report_id,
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
      .get(report.report_id) as Parameters<typeof hydrateReportRow>[0];
    const draftMap = getAiDraftMapByRecordIds(db, [report.record_id]);
    const acquireCheckMap = getAcquireCheckMapByRecordIds(db, [
      report.record_id,
    ]);
    const followUpCase = getFollowUpCaseByRecordId(db, report.record_id);

    return NextResponse.json(
      {
        report: {
          ...hydrateReportRow(row, draftMap.get(report.record_id) ?? null),
          acquire_check: acquireCheckMap.get(report.record_id) ?? null,
          follow_up_case: followUpCase,
        },
        completedLinkedCases,
        followUpExtraction,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save report' },
      { status: 500 }
    );
  }
}
