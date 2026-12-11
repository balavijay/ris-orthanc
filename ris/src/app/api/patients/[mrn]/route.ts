import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import { hydrateOrderRow, ORDER_WITH_CONTEXT_SELECT } from '@/lib/queries';
import type {
  Encounter,
  Patient,
  PatientDetailResponse,
  RadiologyReport,
} from '@/lib/types';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ mrn: string }> }
) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { mrn } = await context.params;
  const db = getDb();

  const patient = db
    .prepare('SELECT * FROM patients WHERE mrn = ?')
    .get(mrn) as Patient | undefined;
  if (!patient) {
    return NextResponse.json({ error: 'Patient not found' }, { status: 404 });
  }

  const encounters = db
    .prepare(
      'SELECT * FROM encounters WHERE mrn = ? ORDER BY encounter_start DESC'
    )
    .all(mrn) as Encounter[];

  const rawOrders = db
    .prepare(
      `${ORDER_WITH_CONTEXT_SELECT} WHERE o.mrn = ? ORDER BY o.order_date_time DESC`
    )
    .all(mrn) as Parameters<typeof hydrateOrderRow>[0][];

  const reports = db
    .prepare(`
      SELECT r.* FROM radiology_reports r
      INNER JOIN radiology_orders o ON o.record_id = r.record_id
      WHERE o.mrn = ?
      ORDER BY r.signed_date_time DESC
    `)
    .all(mrn) as RadiologyReport[];

  const payload: PatientDetailResponse = {
    patient: { ...patient },
    encounters: encounters.map((e) => ({ ...e })),
    orders: rawOrders.map(hydrateOrderRow),
    reports: reports.map((r) => ({ ...r })),
  };

  return NextResponse.json(payload);
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ mrn: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR', 'TECHNOLOGIST']);
  if ('response' in auth) return auth.response;

  const { mrn } = await context.params;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM patients WHERE mrn = ?')
    .get(mrn) as Patient | undefined;
  if (!existing) {
    return NextResponse.json({ error: 'Patient not found' }, { status: 404 });
  }

  const body = (await req.json()) as Partial<Patient>;
  const updatableFields: Array<keyof Patient> = [
    'legal_family_name',
    'legal_given_name',
    'date_of_birth',
    'administrative_sex',
    'patient_status',
    'address_line1',
    'city',
    'state_region',
    'postal_code',
    'country',
    'mobile_phone',
    'email',
    'preferred_language',
    'interpreter_required',
    'emergency_contact_name',
    'emergency_contact_relationship',
    'emergency_contact_phone',
  ];

  const sets: string[] = [];
  const values: unknown[] = [];
  for (const field of updatableFields) {
    if (body[field] !== undefined) {
      sets.push(`${field} = ?`);
      values.push(body[field]);
    }
  }

  if (sets.length > 0) {
    values.push(mrn);
    db.prepare(`UPDATE patients SET ${sets.join(', ')} WHERE mrn = ?`).run(
      ...values
    );
    writeAuditLog(db, {
      event_type: 'PATIENT_UPDATED',
      actor_username: auth.user.username,
      details: `Updated patient ${mrn} fields: ${sets.map((s) => s.split(' ')[0]).join(', ')}`,
    });
  }

  const updated = db
    .prepare('SELECT * FROM patients WHERE mrn = ?')
    .get(mrn) as Patient;

  return NextResponse.json({ patient: { ...updated } });
}
