import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  excelSerialToIsoDate,
  excelSerialToIsoDateTime,
  getDefaultInstanceCount,
  nowIso,
} from '../src/lib/date-utils';
import { closeDb, createDbConnection, resolveDbPath } from '../src/lib/db';
import { emitHl7Message } from '../src/lib/hl7';
import { withFloorTag } from '../src/lib/room-floors';
import type {
  Hl7MessageType,
  PacsTier,
  Patient,
  RadiologyOrder,
  RadiologyReport,
} from '../src/lib/types';

type ExcelRow = Record<string, string | number | null | undefined>;

function str(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s === '' ? null : s;
}

function buildRealisticReport(row: ExcelRow, reportIndex: number) {
  const modality = str(row.Modality) || 'OT';
  const bodySite = str(row.Body_Site) || 'Target Region';
  const laterality = str(row.Laterality);
  const proc = str(row.Requested_Procedure_Description) || `${modality} ${bodySite}`;
  const indication = str(row.Clinical_Indication) || 'Diagnostic evaluation';
  const protocol = str(row.Protocol_Name) || `${modality}_STANDARD`;
  const contrast = str(row.Contrast_Planned) === 'Y';
  const priority = str(row.Priority) || 'Routine';
  const resultStatus = str(row.Result_Status) === 'Final' ? 'Final' : 'Preliminary';

  const sideText =
    laterality && laterality !== 'Not Applicable' && laterality !== 'None'
      ? `${laterality.toLowerCase()} `
      : '';

  const techniqueMap: Record<string, string> = {
    MR: `Multiplanar, multisequence MRI of the ${sideText}${bodySite.toLowerCase()} performed per protocol ${protocol}${contrast ? ' before and after intravenous gadolinium contrast administration' : ' without intravenous contrast'}.`,
    CT: `Helical multidetector CT acquisition through the ${sideText}${bodySite.toLowerCase()} per protocol ${protocol}${contrast ? ' with intravenous iodinated contrast enhancement' : ' without intravenous contrast'}, reconstructed in axial, coronal, and sagittal planes.`,
    US: `Real-time grayscale and color Doppler sonographic evaluation of the ${sideText}${bodySite.toLowerCase()} using high-frequency transducer (${protocol}).`,
    CR: `Digital computed radiography of the ${sideText}${bodySite.toLowerCase()} obtained in standard orthogonal projections (${protocol}).`,
    DX: `Digital radiography of the ${sideText}${bodySite.toLowerCase()} acquired in standard diagnostic views (${protocol}).`,
    MG: `Bilateral/targeted full-field digital mammography with standard CC and MLO views (${protocol}).`,
    PT: `Whole-body FDG PET/CT fusion imaging acquired from skull base to mid-thigh following radiotracer uptake (${protocol}).`,
  };

  const isCritical =
    priority === 'STAT' && reportIndex % 3 === 0 ? 1 : 0;

  let findings = '';
  let impression = '';

  if (isCritical) {
    findings = `Evaluation of the ${sideText}${bodySite.toLowerCase()} demonstrates an acute high-priority abnormality correlating with clinical presentation (${indication}). Surrounding soft tissue planes and adjacent critical structures show reactive changes requiring prompt clinical attention. No technical artifacts limit diagnostic interpretation.`;
    impression = `CRITICAL FINDING: Acute abnormality identified on ${proc} requiring immediate clinical correlation. Communicating directly with ordering provider per hospital critical results policy.`;
  } else if (priority === 'Urgent') {
    findings = `Targeted assessment of the ${sideText}${bodySite.toLowerCase()} shows mild-to-moderate inflammatory or degenerative changes without acute life-threatening hemorrhage, mass effect, or vascular compromise. Visualized osseous structures and adjacent compartments are otherwise unremarkable.`;
    impression = `1. Mild-to-moderate findings on ${proc} correlating with ${indication.toLowerCase()}.\n2. No acute critical abnormality identified; recommend routine clinical follow-up.`;
  } else {
    findings = `The ${sideText}${bodySite.toLowerCase()} demonstrates preserved anatomic alignment and normal parenchymal/soft-tissue appearance. No acute mass, focal lesion, fracture, fluid collection, or abnormal enhancement is identified. Visualized regional structures are within normal limits for age.`;
    impression = `Unremarkable ${proc}. No acute abnormality identified.`;
  }

  const performedEnd =
    excelSerialToIsoDateTime(row.Performed_End_DateTime) ||
    excelSerialToIsoDateTime(row.Last_Updated_DateTime) ||
    nowIso();

  return {
    report_id: `RPT-${String(row.Record_ID || reportIndex)}`,
    record_id: String(row.Record_ID),
    accession_number: String(row.Accession_Number),
    radiologist_id: 'RAD-901',
    radiologist_name: 'Dr. Victor Sterling',
    clinical_history: `${indication}. Priority: ${priority}.`,
    technique:
      techniqueMap[modality] ||
      `Standard diagnostic ${modality} imaging of the ${sideText}${bodySite.toLowerCase()} (${protocol}).`,
    findings,
    impression,
    critical_finding_flag: isCritical,
    report_status: resultStatus,
    signed_date_time: resultStatus === 'Final' ? performedEnd : null,
  };
}

async function main() {
  const xlsxPath = path.resolve(
    process.cwd(),
    '..',
    'radiology_orders_synthetic_data_2.xlsx'
  );
  if (!fs.existsSync(xlsxPath)) {
    throw new Error(`Excel source file not found at ${xlsxPath}`);
  }

  const workbook = XLSX.readFile(xlsxPath);
  const sheetName = 'Radiology_Orders_Data';
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet) {
    throw new Error(`Sheet "${sheetName}" not found in ${xlsxPath}`);
  }

  const rows = XLSX.utils.sheet_to_json<ExcelRow>(worksheet, { defval: null });
  if (rows.length === 0) {
    throw new Error('Excel sheet contains 0 rows.');
  }

  // Deterministic PACS split matching orthanc-active and orthanc-archive
  const finalCompleted = rows
    .filter(
      (r) =>
        str(r.Order_Status) === 'Completed' &&
        str(r.Result_Status) === 'Final'
    )
    .sort((a, b) => {
      const diff = (Number(a.Order_DateTime) || 0) - (Number(b.Order_DateTime) || 0);
      if (diff !== 0) return diff;
      return String(a.Record_ID ?? '').localeCompare(String(b.Record_ID ?? ''));
    });

  const archiveIds = new Set(
    finalCompleted.slice(0, 10).map((r) => String(r.Record_ID))
  );

  const dbPath = resolveDbPath();
  const db = createDbConnection(dbPath);
  const seedNow = nowIso();

  const seededUsers = [
    {
      username: 'doctor',
      password_hash: await bcrypt.hash('Doctor@123', 10),
      full_name: 'Dr. Aris Thorne',
      role: 'DOCTOR',
      provider_or_tech_id: 'PRV-4410',
      department: 'Internal Medicine',
      created_at: seedNow,
    },
    {
      username: 'sofia',
      password_hash: await bcrypt.hash('Sched@123', 10),
      full_name: 'Sofia Martin',
      role: 'SCHEDULING_COORDINATOR',
      provider_or_tech_id: 'SCH-301',
      department: 'Patient Scheduling & Front Desk',
      created_at: seedNow,
    },
    {
      username: 'technologist',
      password_hash: await bcrypt.hash('Tech@123', 10),
      full_name: 'Alex Rivera, RT(R)(MR)',
      role: 'TECHNOLOGIST',
      provider_or_tech_id: 'TECH-802',
      department: 'Imaging Operations',
      created_at: seedNow,
    },
    {
      username: 'radiologist',
      password_hash: await bcrypt.hash('Radio@123', 10),
      full_name: 'Dr. Victor Sterling',
      role: 'RADIOLOGIST',
      provider_or_tech_id: 'RAD-901',
      department: 'Diagnostic Radiology',
      created_at: seedNow,
    },
    {
      username: 'admin',
      password_hash: await bcrypt.hash('Admin@123', 10),
      full_name: 'Sarah Jenkins',
      role: 'ADMIN',
      provider_or_tech_id: 'ADM-001',
      department: 'RIS / PACS Administration',
      created_at: seedNow,
    },
  ];

  const insertUser = db.prepare(`
    INSERT INTO users (
      username, password_hash, full_name, role, provider_or_tech_id, department, created_at
    ) VALUES (
      @username, @password_hash, @full_name, @role, @provider_or_tech_id, @department, @created_at
    )
  `);

  const insertPatient = db.prepare(`
    INSERT OR REPLACE INTO patients (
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

  const insertEncounter = db.prepare(`
    INSERT OR REPLACE INTO encounters (
      encounter_id, mrn, encounter_assigning_authority, patient_class, encounter_status,
      facility_code, facility_name, current_location, attending_provider_id,
      attending_provider_name, encounter_start, payer_name, member_id, plan_name,
      authorization_status, authorization_number
    ) VALUES (
      @encounter_id, @mrn, @encounter_assigning_authority, @patient_class, @encounter_status,
      @facility_code, @facility_name, @current_location, @attending_provider_id,
      @attending_provider_name, @encounter_start, @payer_name, @member_id, @plan_name,
      @authorization_status, @authorization_number
    )
  `);

  const insertOrder = db.prepare(`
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
      @performed_start_date_time, @performed_end_date_time, @technologist_id,
      @result_status, @source_system, @correlation_id, @last_updated_date_time,
      @data_classification, @pacs_tier, @pacs_instance_count, @pacs_last_synced_at
    )
  `);

  const insertReport = db.prepare(`
    INSERT INTO radiology_reports (
      report_id, record_id, accession_number, radiologist_id, radiologist_name,
      clinical_history, technique, findings, impression, critical_finding_flag,
      report_status, signed_date_time
    ) VALUES (
      @report_id, @record_id, @accession_number, @radiologist_id, @radiologist_name,
      @clinical_history, @technique, @findings, @impression, @critical_finding_flag,
      @report_status, @signed_date_time
    )
  `);

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (
      event_type, actor_username, record_id, accession_number,
      study_instance_uid, source_tier, target_tier, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let archiveCount = 0;
  let activeCount = 0;
  let noneCount = 0;
  let reportCount = 0;

  const runSeed = db.transaction(() => {
    db.exec(`
      DELETE FROM ai_schedule_proposals;
      DELETE FROM audit_logs;
      DELETE FROM radiology_reports;
      DELETE FROM radiology_orders;
      DELETE FROM encounters;
      DELETE FROM patients;
      DELETE FROM users;
      DELETE FROM sqlite_sequence WHERE name = 'users';
    `);

    for (const u of seededUsers) {
      insertUser.run(u);
    }

    rows.forEach((row, idx) => {
      const recordId = String(row.Record_ID);
      const mrn = String(row.MRN);
      const encounterId = String(row.Encounter_ID);
      const orderStatus = str(row.Order_Status) || 'Scheduled';
      const resultStatus = str(row.Result_Status);
      const modality = str(row.Modality) || 'OT';

      insertPatient.run({
        mrn,
        assigning_authority: str(row.Assigning_Authority),
        identifier_type: str(row.Identifier_Type),
        legal_family_name: str(row.Legal_Family_Name) || 'Unknown',
        legal_given_name: str(row.Legal_Given_Name) || 'Unknown',
        date_of_birth: excelSerialToIsoDate(row.Date_of_Birth),
        administrative_sex: str(row.Administrative_Sex),
        patient_status: str(row.Patient_Status),
        address_line1: str(row.Address_Line1),
        city: str(row.City),
        state_region: str(row.State_Region),
        postal_code: str(row.Postal_Code),
        country: str(row.Country),
        mobile_phone: str(row.Mobile_Phone),
        email: str(row.Email),
        preferred_language: str(row.Preferred_Language),
        interpreter_required: str(row.Interpreter_Required),
        emergency_contact_name: str(row.Emergency_Contact_Name),
        emergency_contact_relationship: str(row.Emergency_Contact_Relationship),
        emergency_contact_phone: str(row.Emergency_Contact_Phone),
      });

      insertEncounter.run({
        encounter_id: encounterId,
        mrn,
        encounter_assigning_authority: str(row.Encounter_Assigning_Authority),
        patient_class: str(row.Patient_Class),
        encounter_status: str(row.Encounter_Status),
        facility_code: str(row.Facility_Code),
        facility_name: str(row.Facility_Name),
        current_location: str(row.Current_Location),
        attending_provider_id: str(row.Attending_Provider_ID),
        attending_provider_name: str(row.Attending_Provider_Name),
        encounter_start: excelSerialToIsoDateTime(row.Encounter_Start),
        payer_name: str(row.Payer_Name),
        member_id: str(row.Member_ID),
        plan_name: str(row.Plan_Name),
        authorization_status: str(row.Authorization_Status),
        authorization_number: str(row.Authorization_Number),
      });

      let pacsTier: PacsTier = 'NONE';
      let pacsInstanceCount = 0;

      if (archiveIds.has(recordId)) {
        pacsTier = 'ARCHIVE';
        pacsInstanceCount = getDefaultInstanceCount(modality);
        archiveCount += 1;
      } else if (orderStatus === 'Completed' || orderStatus === 'In Progress') {
        pacsTier = 'ACTIVE';
        pacsInstanceCount = getDefaultInstanceCount(modality);
        activeCount += 1;
      } else {
        pacsTier = 'NONE';
        pacsInstanceCount = 0;
        noneCount += 1;
      }

      insertOrder.run({
        record_id: recordId,
        mrn,
        encounter_id: encounterId,
        allergy_status: str(row.Allergy_Status),
        contrast_reaction_history: str(row.Contrast_Reaction_History),
        pregnancy_screening_status: str(row.Pregnancy_Screening_Status),
        accessibility_needs: str(row.Accessibility_Needs),
        transport_mode: str(row.Transport_Mode),
        placer_order_number: str(row.Placer_Order_Number),
        placer_assigning_authority: str(row.Placer_Assigning_Authority),
        filler_order_number: str(row.Filler_Order_Number),
        accession_number: String(row.Accession_Number),
        accession_issuer: str(row.Accession_Issuer),
        requested_procedure_id: str(row.Requested_Procedure_ID),
        requested_procedure_code: str(row.Requested_Procedure_Code),
        requested_procedure_description:
          str(row.Requested_Procedure_Description) || `${modality} Exam`,
        modality,
        body_site: str(row.Body_Site),
        laterality: str(row.Laterality),
        clinical_indication: str(row.Clinical_Indication),
        priority: str(row.Priority) || 'Routine',
        order_status: orderStatus,
        order_date_time: excelSerialToIsoDateTime(row.Order_DateTime),
        ordering_provider_id: str(row.Ordering_Provider_ID),
        ordering_provider_name: str(row.Ordering_Provider_Name),
        referring_provider_id: str(row.Referring_Provider_ID),
        referring_provider_name: str(row.Referring_Provider_Name),
        scheduled_date_time: excelSerialToIsoDateTime(row.Scheduled_DateTime),
        scheduled_location: (() => {
          const rawLoc = str(row.Scheduled_Location);
          return rawLoc ? withFloorTag(rawLoc) : null;
        })(),
        scheduled_station_ae_title: str(row.Scheduled_Station_AE_Title),
        scheduled_procedure_step_id: str(row.Scheduled_Procedure_Step_ID),
        sps_status: str(row.SPS_Status),
        contrast_planned: str(row.Contrast_Planned),
        protocol_name: str(row.Protocol_Name),
        study_instance_uid: str(row.Study_Instance_UID),
        performed_start_date_time: excelSerialToIsoDateTime(
          row.Performed_Start_DateTime
        ),
        performed_end_date_time: excelSerialToIsoDateTime(
          row.Performed_End_DateTime
        ),
        technologist_id: str(row.Technologist_ID),
        result_status: resultStatus,
        source_system: str(row.Source_System),
        correlation_id: str(row.Correlation_ID),
        last_updated_date_time: excelSerialToIsoDateTime(
          row.Last_Updated_DateTime
        ),
        data_classification: str(row.Data_Classification),
        pacs_tier: pacsTier,
        pacs_instance_count: pacsInstanceCount,
        pacs_last_synced_at: pacsTier === 'NONE' ? null : seedNow,
      });

      if (resultStatus === 'Final' || resultStatus === 'Preliminary') {
        insertReport.run(buildRealisticReport(row, idx));
        reportCount += 1;
      }

      if (pacsTier === 'ARCHIVE') {
        insertAudit.run(
          'SEED_TIER_ASSIGNMENT',
          'system',
          recordId,
          String(row.Accession_Number),
          str(row.Study_Instance_UID),
          'ACTIVE',
          'ARCHIVE',
          `Deterministic archive pre-split (earliest completed Final study; ${pacsInstanceCount} instances)`,
          seedNow
        );
      }
    });

    insertAudit.run(
      'DATABASE_SEEDED',
      'system',
      null,
      null,
      null,
      null,
      null,
      `Seeded ${seededUsers.length} users, 50 patients, 50 encounters, 50 orders (ARCHIVE=${archiveCount}, ACTIVE=${activeCount}, NONE=${noneCount}), ${reportCount} reports from radiology_orders_synthetic_data_2.xlsx`,
      seedNow
    );

    const insertSetting = db.prepare(`
      INSERT OR IGNORE INTO app_settings (key, value, updated_by, updated_at)
      VALUES (?, ?, 'system', ?)
    `);
    insertSetting.run('pacs_url_template', '', seedNow);
    insertSetting.run('ai_endpoint_url', '', seedNow);
    insertSetting.run('order_access_agent_url', 'http://127.0.0.1:8090', seedNow);

    const hl7Count = (
      db.prepare('SELECT COUNT(*) AS cnt FROM hl7_messages').get() as {
        cnt: number;
      }
    ).cnt;

    if (hl7Count === 0) {
      const sampleOrders = db
        .prepare('SELECT * FROM radiology_orders ORDER BY order_date_time ASC LIMIT 12')
        .all() as RadiologyOrder[];

      const hl7Sequence: Array<{
        type: Hl7MessageType;
        forceStatus?: string;
      }> = [
        { type: 'ADT^A04' },
        { type: 'ORM^O01' },
        { type: 'SIU^S12' },
        { type: 'ORU^R01' },
        { type: 'ADT^A04' },
        { type: 'ORM^O01', forceStatus: 'AE – Error' },
        { type: 'SIU^S12' },
        { type: 'ORU^R01' },
        { type: 'ADT^A04' },
        { type: 'ORM^O01' },
        { type: 'SIU^S12', forceStatus: 'AE – Error' },
        { type: 'ORU^R01' },
      ];

      hl7Sequence.forEach((spec, idx) => {
        const order = sampleOrders[idx % sampleOrders.length];
        if (!order) return;
        const patient = db
          .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
          .get(order.mrn) as Patient | undefined;
        const report =
          spec.type === 'ORU^R01'
            ? (db
                .prepare('SELECT * FROM radiology_reports WHERE record_id = ? LIMIT 1')
                .get(order.record_id) as RadiologyReport | undefined) || {
                accession_number: order.accession_number,
                findings: 'Preliminary diagnostic imaging evaluation recorded.',
                impression: 'Correlate clinically.',
                report_status: 'Preliminary',
                critical_finding_flag: 0,
              }
            : null;

        emitHl7Message(db, {
          type: spec.type,
          order,
          patient: patient ?? null,
          report,
          actorUsername: 'system',
          forceStatus: spec.forceStatus ?? null,
        });
      });
    }
  });

  runSeed();

  console.log(`[db:seed] Database: ${dbPath}`);
  console.log(`[db:seed] Seeded Users: ${seededUsers.length}`);
  console.log(
    `[db:seed] Seeded Orders: ${rows.length} (ARCHIVE=${archiveCount}, ACTIVE=${activeCount}, NONE=${noneCount})`
  );
  console.log(`[db:seed] Seeded Reports: ${reportCount}`);
  console.log(
    `[db:seed] Archive Record_IDs: ${Array.from(archiveIds).join(', ')}`
  );

  closeDb();
}

main().catch((err) => {
  console.error('[db:seed] Failed:', err);
  process.exit(1);
});
