import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import path from 'node:path';
import { nowIso } from '../src/lib/date-utils';
import { closeDb, getDb, writeAuditLog } from '../src/lib/db';
import type {
  Encounter,
  Patient,
  RadiologyOrder,
  RadiologyReport,
} from '../src/lib/types';

export interface CreatePatientInput {
  mrn: string;
  legal_family_name: string;
  legal_given_name: string;
  date_of_birth?: string | null;
  administrative_sex?: string | null;
  patient_status?: string | null;
  assigning_authority?: string | null;
  identifier_type?: string | null;
  address_line1?: string | null;
  city?: string | null;
  state_region?: string | null;
  postal_code?: string | null;
  country?: string | null;
  mobile_phone?: string | null;
  email?: string | null;
  preferred_language?: string | null;
  interpreter_required?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_relationship?: string | null;
  emergency_contact_phone?: string | null;
}

export function createPatient(
  input: CreatePatientInput,
  db: Database.Database = getDb()
): Patient {
  const stmt = db.prepare(`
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
  `);

  const record: Patient = {
    mrn: input.mrn,
    assigning_authority: input.assigning_authority ?? 'METRO_HOSP_MPI',
    identifier_type: input.identifier_type ?? 'MR',
    legal_family_name: input.legal_family_name,
    legal_given_name: input.legal_given_name,
    date_of_birth: input.date_of_birth ?? null,
    administrative_sex: input.administrative_sex ?? 'O',
    patient_status: input.patient_status ?? 'Active',
    address_line1: input.address_line1 ?? null,
    city: input.city ?? null,
    state_region: input.state_region ?? null,
    postal_code: input.postal_code ?? null,
    country: input.country ?? 'USA',
    mobile_phone: input.mobile_phone ?? null,
    email: input.email ?? null,
    preferred_language: input.preferred_language ?? 'en',
    interpreter_required: input.interpreter_required ?? 'N',
    emergency_contact_name: input.emergency_contact_name ?? null,
    emergency_contact_relationship: input.emergency_contact_relationship ?? null,
    emergency_contact_phone: input.emergency_contact_phone ?? null,
  };

  stmt.run(record);
  return record;
}

export function getPatientByMRN(
  mrn: string,
  db: Database.Database = getDb()
): {
  patient: Patient;
  encounters: Encounter[];
  orders: RadiologyOrder[];
  reports: RadiologyReport[];
} | null {
  const patient = db
    .prepare('SELECT * FROM patients WHERE mrn = ?')
    .get(mrn) as Patient | undefined;
  if (!patient) return null;

  const encounters = db
    .prepare('SELECT * FROM encounters WHERE mrn = ? ORDER BY encounter_start DESC')
    .all(mrn) as Encounter[];

  const orders = db
    .prepare(
      'SELECT * FROM radiology_orders WHERE mrn = ? ORDER BY order_date_time DESC'
    )
    .all(mrn) as RadiologyOrder[];

  const reports = db
    .prepare(
      `SELECT r.* FROM radiology_reports r
       INNER JOIN radiology_orders o ON o.record_id = r.record_id
       WHERE o.mrn = ?
       ORDER BY r.signed_date_time DESC`
    )
    .all(mrn) as RadiologyReport[];

  return { patient, encounters, orders, reports };
}

export interface CreateOrderInput {
  record_id?: string;
  mrn: string;
  encounter_id?: string;
  facility_code?: string | null;
  facility_name?: string | null;
  patient_class?: string | null;
  allergy_status?: string | null;
  contrast_reaction_history?: string | null;
  pregnancy_screening_status?: string | null;
  accessibility_needs?: string | null;
  transport_mode?: string | null;
  accession_number?: string;
  requested_procedure_id?: string | null;
  requested_procedure_code?: string | null;
  requested_procedure_description: string;
  modality: string;
  body_site?: string | null;
  laterality?: string | null;
  clinical_indication?: string | null;
  priority?: string;
  order_status?: string;
  ordering_provider_id?: string | null;
  ordering_provider_name?: string | null;
  referring_provider_id?: string | null;
  referring_provider_name?: string | null;
  scheduled_date_time?: string | null;
  scheduled_location?: string | null;
  scheduled_station_ae_title?: string | null;
  scheduled_procedure_step_id?: string | null;
  contrast_planned?: string | null;
  protocol_name?: string | null;
  study_instance_uid?: string | null;
  actor_username?: string | null;
}

function generateUniqueOrderSuffix(
  db: Database.Database,
  dateCompact: string
): string {
  for (let attempt = 0; attempt < 30; attempt++) {
    const rand = crypto.randomInt(100000, 999999);
    const tsTail = Date.now().toString().slice(-4);
    const candidate = `${tsTail}${rand}`;
    const recCandidate = `REC-2026-${candidate}`;
    const accCandidate = `ACC-${dateCompact}-${candidate}`;
    const clash = db
      .prepare(
        'SELECT 1 FROM radiology_orders WHERE record_id = ? OR accession_number = ? LIMIT 1'
      )
      .get(recCandidate, accCandidate);
    if (!clash) {
      return candidate;
    }
  }
  return `${Date.now().toString().slice(-4)}${crypto
    .randomUUID()
    .replace(/-/g, '')
    .slice(0, 8)
    .toUpperCase()}`;
}

export function createRadiologyOrder(
  input: CreateOrderInput,
  db: Database.Database = getDb()
): RadiologyOrder {
  const ts = nowIso();
  const dateCompact = ts.slice(0, 10).replace(/-/g, '');
  const suffix = generateUniqueOrderSuffix(db, dateCompact);
  const recordId = input.record_id || `REC-2026-${suffix}`;
  const accessionNumber =
    input.accession_number || `ACC-${dateCompact}-${suffix}`;

  let encounterId = input.encounter_id;
  if (!encounterId) {
    const existingEnc = db
      .prepare(
        'SELECT encounter_id FROM encounters WHERE mrn = ? ORDER BY encounter_start DESC LIMIT 1'
      )
      .get(input.mrn) as { encounter_id: string } | undefined;

    if (existingEnc) {
      encounterId = existingEnc.encounter_id;
    } else {
      encounterId = `ENC-${suffix}`;
      db.prepare(`
        INSERT INTO encounters (
          encounter_id, mrn, encounter_assigning_authority, patient_class,
          encounter_status, facility_code, facility_name, current_location,
          attending_provider_id, attending_provider_name, encounter_start,
          payer_name, member_id, plan_name, authorization_status, authorization_number
        ) VALUES (?, ?, 'METRO_HOSP_VISIT', ?, 'Arrived', ?, ?, 'RAD-INTAKE', ?, ?, ?, 'Self-Pay / Pending', 'MEM-PENDING', 'Standard', 'Pending', NULL)
      `).run(
        encounterId,
        input.mrn,
        input.patient_class ?? 'O',
        input.facility_code ?? 'FAC-DAL-01',
        input.facility_name ?? 'Metro General Hospital',
        input.ordering_provider_id ?? 'PRV-4410',
        input.ordering_provider_name ?? 'Dr. Aris Thorne',
        ts
      );
    }
  }

  const studyUid =
    input.study_instance_uid ||
    `1.2.840.113619.2.55.3.604688119.868.${Math.floor(Date.now() / 1000)}.${crypto.randomInt(100000, 999999)}`;

  const spsId = input.scheduled_procedure_step_id || `SPS-${suffix}`;
  const orderStatus = input.order_status || 'Scheduled';

  db.prepare(`
    INSERT INTO radiology_orders (
      record_id, mrn, encounter_id, allergy_status, contrast_reaction_history,
      pregnancy_screening_status, accessibility_needs, transport_mode,
      placer_order_number, placer_assigning_authority, filler_order_number,
      accession_number, accession_issuer, requested_procedure_id,
      requested_procedure_code, requested_procedure_description, modality,
      body_site, laterality, clinical_indication, priority, order_status,
      order_date_time, ordering_provider_id, ordering_provider_name,
      referring_provider_id, referring_provider_name, scheduled_date_time,
      scheduled_location, scheduled_station_ae_title, scheduled_procedure_step_id,
      sps_status, contrast_planned, protocol_name, study_instance_uid,
      performed_start_date_time, performed_end_date_time, technologist_id,
      result_status, source_system, correlation_id, last_updated_date_time,
      data_classification, pacs_tier, pacs_instance_count, pacs_last_synced_at
    ) VALUES (
      @record_id, @mrn, @encounter_id, @allergy_status, @contrast_reaction_history,
      @pregnancy_screening_status, @accessibility_needs, @transport_mode,
      @placer_order_number, @placer_assigning_authority, @filler_order_number,
      @accession_number, @accession_issuer, @requested_procedure_id,
      @requested_procedure_code, @requested_procedure_description, @modality,
      @body_site, @laterality, @clinical_indication, @priority, @order_status,
      @order_date_time, @ordering_provider_id, @ordering_provider_name,
      @referring_provider_id, @referring_provider_name, @scheduled_date_time,
      @scheduled_location, @scheduled_station_ae_title, @scheduled_procedure_step_id,
      @sps_status, @contrast_planned, @protocol_name, @study_instance_uid,
      NULL, NULL, NULL,
      'Scheduled', 'RIS_PORTAL', @correlation_id, @last_updated_date_time,
      'PHI-RESTRICTED', 'NONE', 0, NULL
    )
  `).run({
    record_id: recordId,
    mrn: input.mrn,
    encounter_id: encounterId,
    allergy_status: input.allergy_status ?? 'NKDA',
    contrast_reaction_history: input.contrast_reaction_history ?? 'None',
    pregnancy_screening_status: input.pregnancy_screening_status ?? 'Not Applicable',
    accessibility_needs: input.accessibility_needs ?? 'None',
    transport_mode: input.transport_mode ?? 'Ambulatory',
    placer_order_number: `ORD-PL-${suffix}`,
    placer_assigning_authority: 'METRO_RIS_PORTAL',
    filler_order_number: `ORD-FL-${suffix}`,
    accession_number: accessionNumber,
    accession_issuer: 'METRO_RIS',
    requested_procedure_id:
      input.requested_procedure_id ?? `RP-${input.requested_procedure_code ?? suffix}`,
    requested_procedure_code: input.requested_procedure_code ?? '70450',
    requested_procedure_description: input.requested_procedure_description,
    modality: input.modality,
    body_site: input.body_site ?? 'Unspecified',
    laterality: input.laterality ?? 'Not Applicable',
    clinical_indication: input.clinical_indication ?? 'Diagnostic imaging evaluation',
    priority: input.priority ?? 'Routine',
    order_status: orderStatus,
    order_date_time: ts,
    ordering_provider_id: input.ordering_provider_id ?? 'PRV-4410',
    ordering_provider_name: input.ordering_provider_name ?? 'Dr. Aris Thorne',
    referring_provider_id: input.referring_provider_id ?? input.ordering_provider_id ?? 'PRV-4410',
    referring_provider_name: input.referring_provider_name ?? input.ordering_provider_name ?? 'Dr. Aris Thorne',
    scheduled_date_time:
      input.scheduled_date_time !== undefined
        ? input.scheduled_date_time
        : orderStatus === 'Ordered'
          ? null
          : ts,
    scheduled_location: input.scheduled_location ?? `${input.modality} Suite 1`,
    scheduled_station_ae_title:
      input.scheduled_station_ae_title ?? `DAL_${input.modality}_01`,
    scheduled_procedure_step_id: spsId,
    sps_status: orderStatus === 'Cancelled' ? 'DISCONTINUED' : 'SCHEDULED',
    contrast_planned: input.contrast_planned ?? 'N',
    protocol_name: input.protocol_name ?? `${input.modality}_ROUTINE`,
    study_instance_uid: studyUid,
    correlation_id: `CORR-${recordId}`,
    last_updated_date_time: ts,
  });

  writeAuditLog(db, {
    event_type: 'ORDER_CREATED',
    actor_username: input.actor_username ?? 'system',
    record_id: recordId,
    accession_number: accessionNumber,
    study_instance_uid: studyUid,
    details: `Created ${input.modality} order (${input.requested_procedure_description})`,
  });

  return db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder;
}

export interface UpdateScheduleInput {
  scheduled_date_time?: string | null;
  scheduled_location?: string | null;
  scheduled_station_ae_title?: string | null;
  sps_status?: string | null;
  protocol_name?: string | null;
  actor_username?: string | null;
}

export function updateOrderSchedule(
  recordId: string,
  input: UpdateScheduleInput,
  db: Database.Database = getDb()
): RadiologyOrder | null {
  const existing = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder | undefined;
  if (!existing) return null;

  const ts = nowIso();
  db.prepare(`
    UPDATE radiology_orders
    SET scheduled_date_time = COALESCE(?, scheduled_date_time),
        scheduled_location = COALESCE(?, scheduled_location),
        scheduled_station_ae_title = COALESCE(?, scheduled_station_ae_title),
        sps_status = COALESCE(?, sps_status),
        protocol_name = COALESCE(?, protocol_name),
        last_updated_date_time = ?
    WHERE record_id = ?
  `).run(
    input.scheduled_date_time ?? null,
    input.scheduled_location ?? null,
    input.scheduled_station_ae_title ?? null,
    input.sps_status ?? null,
    input.protocol_name ?? null,
    ts,
    recordId
  );

  writeAuditLog(db, {
    event_type: 'ORDER_SCHEDULED',
    actor_username: input.actor_username ?? 'system',
    record_id: recordId,
    accession_number: existing.accession_number,
    study_instance_uid: existing.study_instance_uid,
    details: `Updated schedule for ${existing.accession_number}`,
  });

  return db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder;
}

export interface UpdateExecutionInput {
  action?: 'START' | 'COMPLETE' | 'SCREENING_ONLY';
  technologist_id?: string | null;
  allergy_status?: string | null;
  contrast_reaction_history?: string | null;
  pregnancy_screening_status?: string | null;
  accessibility_needs?: string | null;
  transport_mode?: string | null;
  performed_start_date_time?: string | null;
  performed_end_date_time?: string | null;
  tech_images_acquired?: number | null;
  tech_contrast_used?: string | null;
  tech_dose_dlp?: string | null;
  tech_notes?: string | null;
  actor_username?: string | null;
}

export function updateExamExecution(
  recordId: string,
  input: UpdateExecutionInput,
  db: Database.Database = getDb()
): RadiologyOrder | null {
  const existing = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder | undefined;
  if (!existing) return null;

  const ts = nowIso();
  let orderStatus = existing.order_status;
  let spsStatus = existing.sps_status;
  let resultStatus = existing.result_status;
  let perfStart = input.performed_start_date_time ?? existing.performed_start_date_time;
  let perfEnd = input.performed_end_date_time ?? existing.performed_end_date_time;

  if (input.action === 'START') {
    orderStatus = 'In Progress';
    spsStatus = 'STARTED';
    resultStatus = 'Pending';
    perfStart = perfStart || ts;
  } else if (input.action === 'COMPLETE') {
    orderStatus = 'Completed';
    spsStatus = 'COMPLETED';
    resultStatus =
      existing.result_status === 'Final' ? 'Final' : 'Preliminary';
    perfStart = perfStart || ts;
    perfEnd = perfEnd || ts;
  }

  db.prepare(`
    UPDATE radiology_orders
    SET order_status = ?,
        sps_status = ?,
        result_status = ?,
        technologist_id = COALESCE(?, technologist_id),
        allergy_status = COALESCE(?, allergy_status),
        contrast_reaction_history = COALESCE(?, contrast_reaction_history),
        pregnancy_screening_status = COALESCE(?, pregnancy_screening_status),
        accessibility_needs = COALESCE(?, accessibility_needs),
        transport_mode = COALESCE(?, transport_mode),
        performed_start_date_time = ?,
        performed_end_date_time = ?,
        tech_images_acquired = COALESCE(?, tech_images_acquired),
        tech_contrast_used = COALESCE(?, tech_contrast_used),
        tech_dose_dlp = COALESCE(?, tech_dose_dlp),
        tech_notes = COALESCE(?, tech_notes),
        last_updated_date_time = ?
    WHERE record_id = ?
  `).run(
    orderStatus,
    spsStatus,
    resultStatus,
    input.technologist_id ?? null,
    input.allergy_status ?? null,
    input.contrast_reaction_history ?? null,
    input.pregnancy_screening_status ?? null,
    input.accessibility_needs ?? null,
    input.transport_mode ?? null,
    perfStart ?? null,
    perfEnd ?? null,
    input.tech_images_acquired ?? null,
    input.tech_contrast_used ?? null,
    input.tech_dose_dlp ?? null,
    input.tech_notes ?? null,
    ts,
    recordId
  );

  writeAuditLog(db, {
    event_type: `EXAM_${input.action || 'UPDATED'}`,
    actor_username: input.actor_username ?? 'system',
    record_id: recordId,
    accession_number: existing.accession_number,
    study_instance_uid: existing.study_instance_uid,
    details: `Exam execution updated (${input.action || 'SCREENING_ONLY'}, status=${orderStatus})`,
  });

  return db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder;
}

export interface UpsertReportInput {
  report_id?: string;
  record_id: string;
  radiologist_id?: string | null;
  radiologist_name?: string | null;
  clinical_history?: string | null;
  technique?: string | null;
  findings?: string | null;
  impression?: string | null;
  critical_finding_flag?: number | boolean;
  report_status?: 'Draft' | 'Preliminary' | 'Final';
  ai_assisted?: number | boolean;
  actor_username?: string | null;
}

export function upsertRadiologyReport(
  input: UpsertReportInput,
  db: Database.Database = getDb()
): RadiologyReport | null {
  const order = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(input.record_id) as RadiologyOrder | undefined;
  if (!order) return null;

  const existing = db
    .prepare('SELECT * FROM radiology_reports WHERE record_id = ? LIMIT 1')
    .get(input.record_id) as RadiologyReport | undefined;

  const ts = nowIso();
  const reportId = input.report_id || existing?.report_id || `RPT-${input.record_id}`;
  const status = input.report_status || existing?.report_status || 'Draft';
  const criticalFlag =
    input.critical_finding_flag !== undefined
      ? input.critical_finding_flag
        ? 1
        : 0
      : existing?.critical_finding_flag ?? 0;
  const aiAssisted =
    input.ai_assisted !== undefined
      ? input.ai_assisted
        ? 1
        : 0
      : existing?.ai_assisted ?? 0;

  const signedDateTime =
    status === 'Final'
      ? existing?.signed_date_time || ts
      : existing?.signed_date_time || null;

  if (existing) {
    db.prepare(`
      UPDATE radiology_reports
      SET radiologist_id = COALESCE(?, radiologist_id),
          radiologist_name = COALESCE(?, radiologist_name),
          clinical_history = COALESCE(?, clinical_history),
          technique = COALESCE(?, technique),
          findings = COALESCE(?, findings),
          impression = COALESCE(?, impression),
          critical_finding_flag = ?,
          report_status = ?,
          signed_date_time = ?,
          ai_assisted = ?
      WHERE report_id = ?
    `).run(
      input.radiologist_id ?? null,
      input.radiologist_name ?? null,
      input.clinical_history ?? null,
      input.technique ?? null,
      input.findings ?? null,
      input.impression ?? null,
      criticalFlag,
      status,
      signedDateTime,
      aiAssisted,
      existing.report_id
    );
  } else {
    db.prepare(`
      INSERT INTO radiology_reports (
        report_id, record_id, accession_number, radiologist_id, radiologist_name,
        clinical_history, technique, findings, impression, critical_finding_flag,
        report_status, signed_date_time, ai_assisted
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      reportId,
      order.record_id,
      order.accession_number,
      input.radiologist_id ?? 'RAD-901',
      input.radiologist_name ?? 'Dr. Victor Sterling',
      input.clinical_history ?? order.clinical_indication ?? null,
      input.technique ?? null,
      input.findings ?? null,
      input.impression ?? null,
      criticalFlag,
      status,
      signedDateTime,
      aiAssisted
    );
  }

  if (aiAssisted) {
    db.prepare(
      'UPDATE ai_drafts SET used_in_report = 1 WHERE record_id = ?'
    ).run(order.record_id);
  }

  // Sync order result_status when report reaches Preliminary or Final
  if (status === 'Final' || status === 'Preliminary') {
    db.prepare(
      'UPDATE radiology_orders SET result_status = ?, last_updated_date_time = ? WHERE record_id = ?'
    ).run(status, ts, order.record_id);
  }

  writeAuditLog(db, {
    event_type: status === 'Final' ? 'REPORT_SIGNED_FINAL' : 'REPORT_SAVED',
    actor_username: input.actor_username ?? 'system',
    record_id: order.record_id,
    accession_number: order.accession_number,
    study_instance_uid: order.study_instance_uid,
    details: `Report ${reportId} saved with status=${status}, critical=${criticalFlag}`,
  });

  return db
    .prepare('SELECT * FROM radiology_reports WHERE report_id = ?')
    .get(reportId) as RadiologyReport;
}

export function cancelOrDeleteOrder(
  recordId: string,
  options: { hardDelete?: boolean; actor_username?: string | null } = {},
  db: Database.Database = getDb()
): { deleted: boolean; cancelled: boolean; order: RadiologyOrder | null } {
  const existing = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder | undefined;
  if (!existing) {
    return { deleted: false, cancelled: false, order: null };
  }

  if (options.hardDelete) {
    db.prepare('DELETE FROM radiology_reports WHERE record_id = ?').run(recordId);
    db.prepare('DELETE FROM radiology_orders WHERE record_id = ?').run(recordId);
    writeAuditLog(db, {
      event_type: 'ORDER_DELETED',
      actor_username: options.actor_username ?? 'system',
      record_id: recordId,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Hard-deleted order ${recordId}`,
    });
    return { deleted: true, cancelled: false, order: existing };
  }

  const ts = nowIso();
  db.prepare(`
    UPDATE radiology_orders
    SET order_status = 'Cancelled',
        sps_status = 'DISCONTINUED',
        result_status = 'Cancelled',
        last_updated_date_time = ?
    WHERE record_id = ?
  `).run(ts, recordId);

  writeAuditLog(db, {
    event_type: 'ORDER_CANCELLED',
    actor_username: options.actor_username ?? 'system',
    record_id: recordId,
    accession_number: existing.accession_number,
    study_instance_uid: existing.study_instance_uid,
    details: `Cancelled order ${recordId}`,
  });

  const updated = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder;

  return { deleted: false, cancelled: true, order: updated };
}

function runCliDemo() {
  const db = getDb();
  const demoMrn = 'MRN-DEMO-9999';
  const demoEnc = 'ENC-DEMO-9999';
  const demoRec = 'REC-DEMO-9999';
  const demoAcc = 'ACC-DEMO-9999';

  console.log('[db:crud-demo] Starting non-destructive CRUD verification...');

  // Clean up any leftover demo rows first
  db.prepare('DELETE FROM radiology_reports WHERE record_id = ?').run(demoRec);
  db.prepare('DELETE FROM radiology_orders WHERE record_id = ?').run(demoRec);
  db.prepare('DELETE FROM encounters WHERE encounter_id = ?').run(demoEnc);
  db.prepare('DELETE FROM patients WHERE mrn = ?').run(demoMrn);

  const beforeCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM radiology_orders').get() as {
      cnt: number;
    }
  ).cnt;

  // 1. Create Patient
  const patient = createPatient(
    {
      mrn: demoMrn,
      legal_family_name: 'Demo',
      legal_given_name: 'Verification',
      date_of_birth: '1985-06-15',
      administrative_sex: 'F',
      mobile_phone: '+1-214-555-9999',
    },
    db
  );
  console.log(`[db:crud-demo] Created patient: ${patient.mrn}`);

  // 2. Create Order
  const createdOrder = createRadiologyOrder(
    {
      record_id: demoRec,
      mrn: demoMrn,
      accession_number: demoAcc,
      requested_procedure_code: '70553',
      requested_procedure_description: 'MRI Brain w/ and w/o Contrast (DEMO)',
      modality: 'MR',
      body_site: 'Brain',
      priority: 'Urgent',
      scheduled_station_ae_title: 'DAL_MR_02',
      actor_username: 'daniel',
    },
    db
  );
  console.log(
    `[db:crud-demo] Created order: ${createdOrder.record_id} (${createdOrder.accession_number})`
  );

  // 3. Read Patient Longitudinal Record
  const longitudinal = getPatientByMRN(demoMrn, db);
  if (!longitudinal || longitudinal.orders.length !== 1) {
    throw new Error('Failed to read created patient/order via getPatientByMRN');
  }
  console.log(
    `[db:crud-demo] Read patient longitudinal record: ${longitudinal.orders.length} order(s), ${longitudinal.encounters.length} encounter(s)`
  );

  // 4. Update Schedule
  const scheduled = updateOrderSchedule(
    demoRec,
    {
      scheduled_location: 'MRI Suite 2',
      scheduled_station_ae_title: 'DAL_MR_02',
      protocol_name: 'BRAIN_DEMO_C+',
      actor_username: 'admin',
    },
    db
  );
  console.log(
    `[db:crud-demo] Updated schedule: ${scheduled?.scheduled_location} / ${scheduled?.protocol_name}`
  );

  // 5. Update Exam Execution (Start & Complete)
  const started = updateExamExecution(
    demoRec,
    {
      action: 'START',
      technologist_id: 'TECH-802',
      allergy_status: 'NKDA',
      pregnancy_screening_status: 'Negative',
      actor_username: 'ravi',
    },
    db
  );
  const completed = updateExamExecution(
    demoRec,
    {
      action: 'COMPLETE',
      technologist_id: 'TECH-802',
      actor_username: 'ravi',
    },
    db
  );
  console.log(
    `[db:crud-demo] Execution lifecycle: ${started?.order_status} -> ${completed?.order_status}`
  );

  // 6. Upsert & Sign Report
  const report = upsertRadiologyReport(
    {
      record_id: demoRec,
      radiologist_id: 'RAD-901',
      radiologist_name: 'Dr. Victor Sterling',
      technique: 'Demo MRI Brain protocol',
      findings: 'No acute intracranial abnormality.',
      impression: 'Normal MRI Brain.',
      report_status: 'Final',
      actor_username: 'elena',
    },
    db
  );
  console.log(
    `[db:crud-demo] Signed report: ${report?.report_id} status=${report?.report_status}`
  );

  // 7. Soft-cancel then hard-delete demo records to preserve seeded state
  const cancelled = cancelOrDeleteOrder(
    demoRec,
    { hardDelete: false, actor_username: 'admin' },
    db
  );
  console.log(
    `[db:crud-demo] Soft-cancelled order status=${cancelled.order?.order_status}`
  );

  cancelOrDeleteOrder(
    demoRec,
    { hardDelete: true, actor_username: 'admin' },
    db
  );
  db.prepare('DELETE FROM encounters WHERE mrn = ?').run(demoMrn);
  db.prepare('DELETE FROM patients WHERE mrn = ?').run(demoMrn);
  db.prepare('DELETE FROM audit_logs WHERE record_id = ?').run(demoRec);

  const afterCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM radiology_orders').get() as {
      cnt: number;
    }
  ).cnt;

  if (beforeCount !== afterCount) {
    throw new Error(
      `Non-destructive check failed: before=${beforeCount}, after=${afterCount}`
    );
  }

  console.log(
    `[db:crud-demo] Cleaned up temp records. Seeded order count intact: ${afterCount}.`
  );
  closeDb();
}

const invokedScript = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedScript.toLowerCase().endsWith('crud-operations.ts')) {
  runCliDemo();
}
