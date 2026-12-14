import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import type { Hl7Message } from '@/lib/types';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'DOCTOR',
    'TECHNOLOGIST',
    'RADIOLOGIST',
  ]);
  if ('response' in auth) return auth.response;

  const { id } = await context.params;
  const msgId = Number(id);
  if (!Number.isFinite(msgId)) {
    return NextResponse.json({ error: 'Invalid HL7 message ID' }, { status: 400 });
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM hl7_messages WHERE id = ? LIMIT 1')
    .get(msgId) as Hl7Message | undefined;
  if (!existing) {
    return NextResponse.json(
      { error: `HL7 message #${id} not found` },
      { status: 404 }
    );
  }

  db.prepare(
    "UPDATE hl7_messages SET ack_status = 'AA – Accepted' WHERE id = ?"
  ).run(msgId);

  writeAuditLog(db, {
    event_type: 'HL7_RESEND',
    actor_username: auth.user.username,
    accession_number: existing.accession_number,
    details: `Resent HL7 ${existing.msg_type} message #${msgId} (accession=${existing.accession_number || 'N/A'}) -> AA – Accepted`,
  });

  const updated = db
    .prepare('SELECT * FROM hl7_messages WHERE id = ? LIMIT 1')
    .get(msgId) as Hl7Message;

  return NextResponse.json({ message: { ...updated } });
}
