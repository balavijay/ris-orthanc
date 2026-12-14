import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { getAllPacsHealth } from '@/lib/pacs-client';
import type { AuditLog, DashboardResponse } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const db = getDb();

  const kpiRow = db
    .prepare(`
      SELECT
        COUNT(*) AS totalOrders,
        SUM(CASE WHEN order_status IN ('Completed', 'In Progress') AND (result_status IS NULL OR result_status != 'Final') THEN 1 ELSE 0 END) AS pendingReads,
        SUM(CASE WHEN priority = 'STAT' THEN 1 ELSE 0 END) AS statExams,
        SUM(CASE WHEN contrast_planned = 'Y' THEN 1 ELSE 0 END) AS contrastStudies,
        SUM(CASE WHEN order_status = 'Completed' THEN 1 ELSE 0 END) AS completedOrders,
        SUM(CASE WHEN order_status = 'In Progress' THEN 1 ELSE 0 END) AS inProgressOrders,
        SUM(CASE WHEN order_status = 'Scheduled' THEN 1 ELSE 0 END) AS scheduledOrders,
        SUM(CASE WHEN order_status = 'Cancelled' THEN 1 ELSE 0 END) AS cancelledOrders,
        SUM(CASE WHEN pacs_tier = 'ACTIVE' THEN 1 ELSE 0 END) AS activePacsStudies,
        SUM(CASE WHEN pacs_tier = 'ARCHIVE' THEN 1 ELSE 0 END) AS archivePacsStudies
      FROM radiology_orders
    `)
    .get() as Record<string, number | null>;

  const criticalRow = db
    .prepare(
      'SELECT COUNT(*) AS criticalFindings FROM radiology_reports WHERE critical_finding_flag = 1'
    )
    .get() as { criticalFindings: number };

  const aiDraftRow = db
    .prepare('SELECT COUNT(*) AS aiDraftsCount FROM ai_drafts')
    .get() as { aiDraftsCount: number };

  const hl7Counts = db
    .prepare(
      `SELECT
        COUNT(*) AS hl7TotalCount,
        SUM(CASE WHEN ack_status LIKE 'AE%' THEN 1 ELSE 0 END) AS hl7ErrorCount
       FROM hl7_messages`
    )
    .get() as { hl7TotalCount: number | null; hl7ErrorCount: number | null };

  const modalityBreakdown = db
    .prepare(
      'SELECT modality, COUNT(*) AS count FROM radiology_orders GROUP BY modality ORDER BY count DESC, modality ASC'
    )
    .all() as Array<{ modality: string; count: number }>;

  const facilityBreakdown = db
    .prepare(`
      SELECT
        COALESCE(e.facility_code, 'UNKNOWN') AS facility_code,
        COALESCE(e.facility_name, 'Unknown Facility') AS facility_name,
        COUNT(*) AS count
      FROM radiology_orders o
      LEFT JOIN encounters e ON e.encounter_id = o.encounter_id
      GROUP BY e.facility_code, e.facility_name
      ORDER BY count DESC
    `)
    .all() as Array<{ facility_code: string; facility_name: string; count: number }>;

  const statusBreakdown = db
    .prepare(
      'SELECT order_status AS status, COUNT(*) AS count FROM radiology_orders GROUP BY order_status ORDER BY count DESC'
    )
    .all() as Array<{ status: string; count: number }>;

  const recentAuditLogs = db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 12')
    .all() as AuditLog[];

  const pacsHealth = await getAllPacsHealth();

  const payload: DashboardResponse = {
    kpis: {
      totalOrders: kpiRow.totalOrders ?? 0,
      pendingReads: kpiRow.pendingReads ?? 0,
      statExams: kpiRow.statExams ?? 0,
      contrastStudies: kpiRow.contrastStudies ?? 0,
      completedOrders: kpiRow.completedOrders ?? 0,
      inProgressOrders: kpiRow.inProgressOrders ?? 0,
      scheduledOrders: kpiRow.scheduledOrders ?? 0,
      cancelledOrders: kpiRow.cancelledOrders ?? 0,
      activePacsStudies: kpiRow.activePacsStudies ?? 0,
      archivePacsStudies: kpiRow.archivePacsStudies ?? 0,
      criticalFindings: criticalRow.criticalFindings ?? 0,
      aiDraftsCount: aiDraftRow.aiDraftsCount ?? 0,
      criticalResultsCount: criticalRow.criticalFindings ?? 0,
      hl7TotalCount: hl7Counts.hl7TotalCount ?? 0,
      hl7ErrorCount: hl7Counts.hl7ErrorCount ?? 0,
    },
    modalityBreakdown: modalityBreakdown.map((r) => ({ ...r })),
    facilityBreakdown: facilityBreakdown.map((r) => ({ ...r })),
    statusBreakdown: statusBreakdown.map((r) => ({ ...r })),
    pacsHealth,
    recentAuditLogs: recentAuditLogs.map((l) => ({ ...l })),
  };

  return NextResponse.json(payload);
}
