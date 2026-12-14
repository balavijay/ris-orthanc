import type Database from 'better-sqlite3';
import { hydrateAiDraftRow, type RawAiDraftRow } from './ai-agent';
import { getDb } from './db';
import { getViewerUrls } from './pacs-client';
import type {
  AiDraft,
  PacsTier,
  RadiologyOrder,
  RadiologyOrderWithContext,
  RadiologyReport,
  RadiologyReportWithContext,
} from './types';

interface RawOrderJoined extends RadiologyOrder {
  legal_family_name: string;
  legal_given_name: string;
  date_of_birth: string | null;
  administrative_sex: string | null;
  mobile_phone: string | null;
  interpreter_required: string | null;
  facility_code: string | null;
  facility_name: string | null;
  patient_class: string | null;
  authorization_status: string | null;
  report_id: string | null;
  report_status: string | null;
  critical_finding_flag: number | null;
  signed_date_time: string | null;
}

export function hydrateOrderRow(row: RawOrderJoined): RadiologyOrderWithContext {
  const plain = { ...row };
  const pacsTier = (plain.pacs_tier || 'NONE') as PacsTier;
  return {
    ...plain,
    pacs_tier: pacsTier,
    patient_name: `${plain.legal_given_name} ${plain.legal_family_name}`.trim(),
    viewer_urls: getViewerUrls(pacsTier, plain.study_instance_uid, null, {
      mrn: plain.mrn,
      accessionNumber: plain.accession_number,
    }),
  };
}

export const ORDER_WITH_CONTEXT_SELECT = `
  SELECT
    o.*,
    p.legal_family_name,
    p.legal_given_name,
    p.date_of_birth,
    p.administrative_sex,
    p.mobile_phone,
    p.interpreter_required,
    e.facility_code,
    e.facility_name,
    e.patient_class,
    e.authorization_status,
    r.report_id,
    r.report_status,
    r.critical_finding_flag,
    r.signed_date_time
  FROM radiology_orders o
  INNER JOIN patients p ON p.mrn = o.mrn
  LEFT JOIN encounters e ON e.encounter_id = o.encounter_id
  LEFT JOIN radiology_reports r ON r.record_id = o.record_id
`;

export function getOrderWithContextById(
  recordId: string
): RadiologyOrderWithContext | null {
  const db = getDb();
  const row = db
    .prepare(`${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id = ? LIMIT 1`)
    .get(recordId) as RawOrderJoined | undefined;
  return row ? hydrateOrderRow(row) : null;
}

interface RawReportJoined extends RadiologyReport {
  mrn: string;
  legal_family_name: string;
  legal_given_name: string;
  date_of_birth: string | null;
  administrative_sex: string | null;
  modality: string;
  body_site: string | null;
  laterality: string | null;
  requested_procedure_description: string;
  clinical_indication: string | null;
  priority: string;
  order_status: string;
  result_status: string | null;
  study_instance_uid: string | null;
  pacs_tier: PacsTier;
  pacs_instance_count: number;
  allergy_status: string | null;
  contrast_planned: string | null;
  performed_end_date_time: string | null;
}

export function hydrateReportRow(
  row: RawReportJoined,
  aiDraft: AiDraft | null = null
): RadiologyReportWithContext {
  const plain = { ...row };
  const pacsTier = (plain.pacs_tier || 'NONE') as PacsTier;
  return {
    report_id: plain.report_id,
    record_id: plain.record_id,
    accession_number: plain.accession_number,
    radiologist_id: plain.radiologist_id,
    radiologist_name: plain.radiologist_name,
    clinical_history: plain.clinical_history,
    technique: plain.technique,
    findings: plain.findings,
    impression: plain.impression,
    critical_finding_flag: plain.critical_finding_flag,
    report_status: plain.report_status,
    signed_date_time: plain.signed_date_time,
    ai_assisted: plain.ai_assisted ?? 0,
    critical_acknowledged: plain.critical_acknowledged ?? 0,
    critical_ack_by: plain.critical_ack_by ?? null,
    critical_ack_at: plain.critical_ack_at ?? null,
    distributed_channels: plain.distributed_channels ?? null,
    distributed_at: plain.distributed_at ?? null,
    mrn: plain.mrn,
    patient_name: `${plain.legal_given_name} ${plain.legal_family_name}`.trim(),
    date_of_birth: plain.date_of_birth,
    administrative_sex: plain.administrative_sex,
    modality: plain.modality,
    body_site: plain.body_site,
    laterality: plain.laterality,
    requested_procedure_description: plain.requested_procedure_description,
    clinical_indication: plain.clinical_indication,
    priority: plain.priority,
    order_status: plain.order_status,
    result_status: plain.result_status,
    study_instance_uid: plain.study_instance_uid,
    pacs_tier: pacsTier,
    pacs_instance_count: plain.pacs_instance_count,
    allergy_status: plain.allergy_status,
    contrast_planned: plain.contrast_planned,
    performed_end_date_time: plain.performed_end_date_time,
    ai_draft: aiDraft,
    viewer_urls: getViewerUrls(pacsTier, plain.study_instance_uid, null, {
      mrn: plain.mrn,
      accessionNumber: plain.accession_number,
    }),
  };
}

export function getAiDraftMapByRecordIds(
  db: Database.Database,
  recordIds: string[]
): Map<string, AiDraft> {
  const map = new Map<string, AiDraft>();
  if (recordIds.length === 0) return map;
  const placeholders = recordIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM ai_drafts WHERE record_id IN (${placeholders})`)
    .all(...recordIds) as RawAiDraftRow[];
  for (const row of rows) {
    map.set(row.record_id, hydrateAiDraftRow(row));
  }
  return map;
}

export const REPORT_WITH_CONTEXT_SELECT = `
  SELECT
    r.*,
    o.mrn,
    p.legal_family_name,
    p.legal_given_name,
    p.date_of_birth,
    p.administrative_sex,
    o.modality,
    o.body_site,
    o.laterality,
    o.requested_procedure_description,
    o.clinical_indication,
    o.priority,
    o.order_status,
    o.result_status,
    o.study_instance_uid,
    o.pacs_tier,
    o.pacs_instance_count,
    o.allergy_status,
    o.contrast_planned,
    o.performed_end_date_time
  FROM radiology_reports r
  INNER JOIN radiology_orders o ON o.record_id = r.record_id
  INNER JOIN patients p ON p.mrn = o.mrn
`;
