import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import type { Hl7Message } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'TECHNOLOGIST', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const msgType = searchParams.get('type')?.trim() || '';
  const status = searchParams.get('status')?.trim() || '';
  const search = searchParams.get('search')?.trim() || '';

  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (msgType && msgType !== 'ALL') {
    conditions.push('msg_type = ?');
    params.push(msgType);
  }
  if (status && status !== 'ALL') {
    conditions.push('ack_status = ?');
    params.push(status);
  }
  if (search) {
    const like = `%${search}%`;
    conditions.push(
      '(accession_number LIKE ? OR mrn LIKE ? OR msg_type LIKE ? OR raw_message LIKE ?)'
    );
    params.push(like, like, like, like);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const messages = db
    .prepare(
      `SELECT * FROM hl7_messages ${whereClause} ORDER BY id DESC LIMIT 200`
    )
    .all(...params) as Hl7Message[];

  const countRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN ack_status LIKE 'AA%' THEN 1 ELSE 0 END) AS accepted,
        SUM(CASE WHEN ack_status LIKE 'AE%' THEN 1 ELSE 0 END) AS errors
       FROM hl7_messages`
    )
    .get() as {
    total: number | null;
    accepted: number | null;
    errors: number | null;
  };

  return NextResponse.json({
    messages: messages.map((m) => ({ ...m })),
    counts: {
      total: countRow.total ?? 0,
      accepted: countRow.accepted ?? 0,
      errors: countRow.errors ?? 0,
    },
  });
}
