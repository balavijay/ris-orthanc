import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import type { Encounter } from '@/lib/types';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ encounterId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  const { encounterId } = await context.params;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM encounters WHERE encounter_id = ?')
    .get(encounterId) as Encounter | undefined;
  if (!existing) {
    return NextResponse.json(
      { error: 'Encounter not found' },
      { status: 404 }
    );
  }

  const body = (await req.json()) as Partial<Encounter>;
  const fields: Array<keyof Encounter> = [
    'encounter_status',
    'current_location',
    'payer_name',
    'member_id',
    'plan_name',
    'authorization_status',
    'authorization_number',
  ];

  const sets: string[] = [];
  const values: unknown[] = [];
  for (const field of fields) {
    if (body[field] !== undefined) {
      sets.push(`${field} = ?`);
      values.push(body[field]);
    }
  }

  if (sets.length > 0) {
    values.push(encounterId);
    db.prepare(
      `UPDATE encounters SET ${sets.join(', ')} WHERE encounter_id = ?`
    ).run(...values);
    writeAuditLog(db, {
      event_type: 'ENCOUNTER_UPDATED',
      actor_username: auth.user.username,
      details: `Updated encounter ${encounterId}: ${sets.map((s) => s.split(' ')[0]).join(', ')}`,
    });
  }

  const updated = db
    .prepare('SELECT * FROM encounters WHERE encounter_id = ?')
    .get(encounterId) as Encounter;
  return NextResponse.json({ encounter: { ...updated } });
}
