import { NextRequest, NextResponse } from 'next/server';
import {
  getAcquireCheckAgentHealth,
  getAcquireCheckMapByRecordIds,
} from '@/lib/acquire-check-client';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { hydrateOrderRow, ORDER_WITH_CONTEXT_SELECT } from '@/lib/queries';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR', 'TECHNOLOGIST']);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const modality = searchParams.get('modality')?.trim() || '';
  const aeTitle = searchParams.get('aeTitle')?.trim() || '';
  const status = searchParams.get('status')?.trim() || '';
  const search = searchParams.get('search')?.trim() || '';

  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (status && status !== 'ALL') {
    conditions.push('o.order_status = ?');
    params.push(status);
  } else {
    conditions.push(
      "o.order_status IN ('Scheduled', 'Arrived', 'In Progress', 'Completed')"
    );
  }

  if (modality && modality !== 'ALL') {
    conditions.push('o.modality = ?');
    params.push(modality);
  }
  if (aeTitle && aeTitle !== 'ALL') {
    conditions.push('o.scheduled_station_ae_title = ?');
    params.push(aeTitle);
  }
  if (search) {
    const like = `%${search}%`;
    conditions.push(
      `(o.accession_number LIKE ? OR o.mrn LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR o.requested_procedure_description LIKE ? OR o.scheduled_station_ae_title LIKE ?)`
    );
    params.push(like, like, like, like, like, like);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(`
      ${ORDER_WITH_CONTEXT_SELECT}
      ${whereClause}
      ORDER BY
        CASE o.order_status
          WHEN 'In Progress' THEN 1
          WHEN 'Arrived' THEN 2
          WHEN 'Scheduled' THEN 3
          WHEN 'Completed' THEN 4
          ELSE 5
        END ASC,
        CASE o.priority
          WHEN 'STAT' THEN 1
          WHEN 'Urgent' THEN 2
          ELSE 3
        END ASC,
        o.scheduled_date_time ASC
    `)
    .all(...params) as Parameters<typeof hydrateOrderRow>[0][];

  const aeTitles = db
    .prepare(
      'SELECT DISTINCT scheduled_station_ae_title FROM radiology_orders WHERE scheduled_station_ae_title IS NOT NULL ORDER BY scheduled_station_ae_title ASC'
    )
    .all() as Array<{ scheduled_station_ae_title: string }>;

  const recordIds = rows.map((r) => r.record_id);
  const acquireCheckMap = getAcquireCheckMapByRecordIds(db, recordIds);
  const worklist = rows.map((row) => ({
    ...hydrateOrderRow(row),
    acquire_check: acquireCheckMap.get(row.record_id) ?? null,
  }));
  const acquireChecks = Object.fromEntries(acquireCheckMap.entries());
  const agentHealth = await getAcquireCheckAgentHealth();

  return NextResponse.json({
    worklist,
    aeTitles: aeTitles.map((r) => r.scheduled_station_ae_title),
    acquireChecks,
    agentHealth,
  });
}
