import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import type { Encounter } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const search = searchParams.get('search')?.trim() || '';

  const db = getDb();
  const where = search
    ? `WHERE e.encounter_id LIKE ? OR e.mrn LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR e.authorization_number LIKE ?`
    : '';
  const like = `%${search}%`;
  const params = search ? [like, like, like, like, like] : [];

  const encounters = db
    .prepare(`
      SELECT e.*, (p.legal_given_name || ' ' || p.legal_family_name) AS patient_name
      FROM encounters e
      INNER JOIN patients p ON p.mrn = e.mrn
      ${where}
      ORDER BY e.encounter_start DESC, e.rowid DESC
    `)
    .all(...params) as Array<Encounter & { patient_name: string }>;

  return NextResponse.json({ encounters: encounters.map((e) => ({ ...e })) });
}
