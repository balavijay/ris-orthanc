import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import type { Patient } from '@/lib/types';

interface PatientListRow extends Patient {
  row_id?: number;
  order_count: number;
  last_order_date: string | null;
  latest_allergy_status: string | null;
  case_status: string;
  accession_numbers?: string[];
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const search = searchParams.get('search')?.trim() || '';
  const interpreter = searchParams.get('interpreter')?.trim() || '';
  const caseStatus = searchParams.get('caseStatus')?.trim() || '';

  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (search) {
    const like = `%${search}%`;
    conditions.push(
      `(p.mrn LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ? OR (p.legal_given_name || ' ' || p.legal_family_name) LIKE ? OR p.mobile_phone LIKE ? OR p.email LIKE ?)`
    );
    params.push(like, like, like, like, like, like);
  }
  if (interpreter === 'Y' || interpreter === 'N') {
    conditions.push('p.interpreter_required = ?');
    params.push(interpreter);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(`
      SELECT
        p.*,
        p.rowid AS row_id,
        COUNT(o.record_id) AS order_count,
        MAX(o.order_date_time) AS last_order_date,
        (
          SELECT o2.allergy_status
          FROM radiology_orders o2
          WHERE o2.mrn = p.mrn
          ORDER BY o2.order_date_time DESC
          LIMIT 1
        ) AS latest_allergy_status,
        COALESCE(
          (
            SELECT o3.order_status
            FROM radiology_orders o3
            WHERE o3.mrn = p.mrn
            ORDER BY o3.order_date_time DESC, o3.record_id DESC
            LIMIT 1
          ),
          'No Orders'
        ) AS case_status
      FROM patients p
      LEFT JOIN radiology_orders o ON o.mrn = p.mrn
      ${whereClause}
      GROUP BY p.mrn
      ORDER BY p.rowid DESC
    `)
    .all(...params) as PatientListRow[];

  const accRows = db
    .prepare(
      'SELECT mrn, accession_number FROM radiology_orders ORDER BY order_date_time DESC, rowid DESC'
    )
    .all() as Array<{ mrn: string; accession_number: string }>;

  const accByMrn = new Map<string, string[]>();
  for (const row of accRows) {
    if (!accByMrn.has(row.mrn)) {
      accByMrn.set(row.mrn, []);
    }
    accByMrn.get(row.mrn)!.push(row.accession_number);
  }

  const filtered =
    caseStatus && caseStatus.toUpperCase() !== 'ALL'
      ? rows.filter(
          (r) =>
            (r.case_status || 'No Orders').toLowerCase() ===
            caseStatus.toLowerCase()
        )
      : rows;

  return NextResponse.json({
    patients: filtered.map((r) => ({
      ...r,
      accession_numbers: accByMrn.get(r.mrn) ?? [],
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as Partial<Patient>;
    if (
      !body.mrn?.trim() ||
      !body.legal_family_name?.trim() ||
      !body.legal_given_name?.trim()
    ) {
      return NextResponse.json(
        { error: 'mrn, legal_family_name, and legal_given_name are required' },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT mrn FROM patients WHERE mrn = ?')
      .get(body.mrn.trim());
    if (existing) {
      return NextResponse.json(
        { error: `Patient with MRN ${body.mrn} already exists` },
        { status: 409 }
      );
    }

    const patient: Patient = {
      mrn: body.mrn.trim(),
      assigning_authority: body.assigning_authority ?? 'METRO_HOSP_MPI',
      identifier_type: body.identifier_type ?? 'MR',
      legal_family_name: body.legal_family_name.trim(),
      legal_given_name: body.legal_given_name.trim(),
      date_of_birth: body.date_of_birth ?? null,
      administrative_sex: body.administrative_sex ?? 'O',
      patient_status: body.patient_status ?? 'Active',
      address_line1: body.address_line1 ?? null,
      city: body.city ?? null,
      state_region: body.state_region ?? null,
      postal_code: body.postal_code ?? null,
      country: body.country ?? 'USA',
      mobile_phone: body.mobile_phone ?? null,
      email: body.email ?? null,
      preferred_language: body.preferred_language ?? 'en',
      interpreter_required: body.interpreter_required ?? 'N',
      emergency_contact_name: body.emergency_contact_name ?? null,
      emergency_contact_relationship:
        body.emergency_contact_relationship ?? null,
      emergency_contact_phone: body.emergency_contact_phone ?? null,
    };

    db.prepare(`
      INSERT INTO patients (
        mrn, assigning_authority, identifier_type, legal_family_name, legal_given_name,
        date_of_birth, administrative_sex, patient_status, address_line1, city,
        state_region, postal_code, country, mobile_phone, email, preferred_language,
        interpreter_required, emergency_contact_name, emergency_contact_relationship,
        emergency_contact_phone
      ) VALUES (
        @mrn, @assigning_authority, @identifier_type, @legal_family_name, @legal_given_name,
        @date_of_birth, @administrative_sex, @patient_status, @address_line1, @city,
        @state_region, @postal_code, @country, @mobile_phone, @email, @preferred_language,
        @interpreter_required, @emergency_contact_name, @emergency_contact_relationship,
        @emergency_contact_phone
      )
    `).run(patient);

    writeAuditLog(db, {
      event_type: 'PATIENT_CREATED',
      actor_username: auth.user.username,
      details: `Registered patient ${patient.mrn} (${patient.legal_given_name} ${patient.legal_family_name})`,
    });

    emitHl7Message(db, {
      type: 'ADT^A04',
      patient,
      actorUsername: auth.user.username,
    });

    return NextResponse.json({ patient }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to create patient' },
      { status: 500 }
    );
  }
}
