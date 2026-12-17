import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import type { AuditLog } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const eventType = searchParams.get('eventType')?.trim() || '';
  const tier = searchParams.get('tier')?.trim() || '';
  const search = searchParams.get('search')?.trim() || '';
  const recordId = searchParams.get('recordId')?.trim() || '';
  const accessionNumber = searchParams.get('accessionNumber')?.trim() || '';
  const studyInstanceUid = searchParams.get('studyInstanceUid')?.trim() || '';
  const limit = Math.min(
    Math.max(Number(searchParams.get('limit') || 100), 1),
    500
  );

  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  const recordOrClauses: string[] = [];
  if (recordId) {
    recordOrClauses.push('record_id = ?');
    params.push(recordId);
  }
  if (accessionNumber) {
    recordOrClauses.push('accession_number = ?');
    params.push(accessionNumber);
  }
  if (studyInstanceUid) {
    recordOrClauses.push('study_instance_uid = ?');
    params.push(studyInstanceUid);
  }
  if (recordOrClauses.length > 0) {
    conditions.push(`(${recordOrClauses.join(' OR ')})`);
  }

  if (eventType && eventType !== 'ALL') {
    conditions.push('event_type = ?');
    params.push(eventType);
  }
  if (tier && tier !== 'ALL') {
    conditions.push('(source_tier = ? OR target_tier = ?)');
    params.push(tier, tier);
  }
  if (search) {
    const like = `%${search}%`;
    conditions.push(
      `(event_type LIKE ? OR actor_username LIKE ? OR record_id LIKE ? OR accession_number LIKE ? OR details LIKE ?)`
    );
    params.push(like, like, like, like, like);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit);

  const logs = db
    .prepare(
      `SELECT * FROM audit_logs ${whereClause} ORDER BY id DESC LIMIT ?`
    )
    .all(...params) as AuditLog[];

  return NextResponse.json({ logs: logs.map((l) => ({ ...l })) });
}
