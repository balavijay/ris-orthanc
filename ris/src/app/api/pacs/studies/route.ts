import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { getAllPacsHealth } from '@/lib/pacs-client';
import { hydrateOrderRow, ORDER_WITH_CONTEXT_SELECT } from '@/lib/queries';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const tier = searchParams.get('tier')?.trim().toUpperCase() || 'ALL';
  const modality = searchParams.get('modality')?.trim() || '';
  const search = searchParams.get('search')?.trim() || '';

  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (tier === 'ACTIVE' || tier === 'ARCHIVE' || tier === 'NONE') {
    conditions.push('o.pacs_tier = ?');
    params.push(tier);
  } else {
    conditions.push("o.pacs_tier IN ('ACTIVE', 'ARCHIVE')");
  }

  if (modality && modality !== 'ALL') {
    conditions.push('o.modality = ?');
    params.push(modality);
  }

  if (search) {
    const like = `%${search}%`;
    conditions.push(
      `(o.accession_number LIKE ? OR o.record_id LIKE ? OR o.mrn LIKE ? OR o.study_instance_uid LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR o.requested_procedure_description LIKE ?)`
    );
    params.push(like, like, like, like, like, like, like);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `${ORDER_WITH_CONTEXT_SELECT} ${whereClause} ORDER BY o.order_date_time DESC, o.last_updated_date_time DESC, o.rowid DESC`
    )
    .all(...params) as Parameters<typeof hydrateOrderRow>[0][];

  const countRow = db
    .prepare(`
      SELECT
        SUM(CASE WHEN pacs_tier = 'ACTIVE' THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN pacs_tier = 'ARCHIVE' THEN 1 ELSE 0 END) AS archive,
        SUM(CASE WHEN pacs_tier = 'NONE' THEN 1 ELSE 0 END) AS none,
        COUNT(*) AS total
      FROM radiology_orders
    `)
    .get() as {
    active: number | null;
    archive: number | null;
    none: number | null;
    total: number | null;
  };

  const health = await getAllPacsHealth();

  return NextResponse.json({
    studies: rows.map(hydrateOrderRow),
    counts: {
      active: countRow.active ?? 0,
      archive: countRow.archive ?? 0,
      none: countRow.none ?? 0,
      total: countRow.total ?? 0,
    },
    health,
  });
}
