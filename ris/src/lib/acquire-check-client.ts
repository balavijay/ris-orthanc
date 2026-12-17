import type Database from 'better-sqlite3';
import { nowIso } from './date-utils';
import { getDb } from './db';
import type {
  AcquireCheckAgentHealth,
  AcquireCheckPayload,
  AcquireCheckRecord,
  AcquireCheckStatus,
  Patient,
  RadiologyOrder,
} from './types';

const DEFAULT_ACQUIRE_CHECK_AGENT_URL = 'http://127.0.0.1:8091';

const VALID_STATUSES: ReadonlySet<AcquireCheckStatus> = new Set([
  'PROTOCOL_ONLY',
  'PENDING_SIGNOFF',
  'SIGNED_OFF',
  'REPEAT_REQUESTED',
  'ESCALATED',
]);

export function getAcquireCheckAgentUrl(): string {
  try {
    const db = getDb();
    const row = db
      .prepare(
        "SELECT value FROM app_settings WHERE key = 'acquire_check_agent_url' LIMIT 1"
      )
      .get() as { value: string } | undefined;
    const configured = row?.value?.trim();
    if (configured) return configured.replace(/\/+$/, '');
  } catch {
    // ignore DB lookup failure and fall back to env/default
  }
  const envUrl = process.env.ACQUIRE_CHECK_AGENT_URL?.trim();
  return (envUrl || DEFAULT_ACQUIRE_CHECK_AGENT_URL).replace(/\/+$/, '');
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /timeout|timed out|aborted/i.test(err.message)
  );
}

function toNullableNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function normalizeAcquireStatus(
  rawStatus: string | undefined | null,
  fallback: AcquireCheckStatus = 'PENDING_SIGNOFF'
): AcquireCheckStatus {
  const upper = (rawStatus || '').trim().toUpperCase() as AcquireCheckStatus;
  return VALID_STATUSES.has(upper) ? upper : fallback;
}

/**
 * Extracts numeric DLP (in mGy*cm) from strings like "450 mGy·cm", "520.5", or numbers.
 */
export function parseDoseDlp(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : null;
  }
  const text = String(raw).trim();
  if (!text) return null;
  const dlpSpecific = text.match(/dlp\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
  if (dlpSpecific) {
    const num = Number(dlpSpecific[1]);
    return Number.isFinite(num) ? num : null;
  }
  const generic = text.match(/(\d+(?:\.\d+)?)/);
  if (!generic) return null;
  const num = Number(generic[1]);
  return Number.isFinite(num) ? num : null;
}

export async function getAcquireCheckAgentHealth(): Promise<AcquireCheckAgentHealth> {
  const url = getAcquireCheckAgentUrl();
  try {
    const res = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(2500),
      cache: 'no-store',
    });
    if (!res.ok) {
      return {
        online: false,
        url,
        error: `HTTP ${res.status} from ${url}/health`,
      };
    }
    const json = (await res.json()) as Record<string, unknown>;
    return {
      online: json.status === 'ok' || res.ok,
      url,
      service:
        typeof json.service === 'string' ? json.service : 'acquire-check-agent',
      port: typeof json.port === 'number' ? json.port : 8091,
      llm_mode:
        typeof json.llm_mode === 'string' ? json.llm_mode : 'rules_fallback',
      llm_model: typeof json.llm_model === 'string' ? json.llm_model : 'gpt-5',
      openai_configured:
        typeof json.openai_configured === 'boolean'
          ? json.openai_configured
          : undefined,
      checkpointer:
        typeof json.checkpointer === 'string' ? json.checkpointer : 'sqlite',
      pending_signoffs:
        typeof json.pending_signoffs === 'number' ? json.pending_signoffs : 0,
      protocol_count:
        typeof json.protocol_count === 'number' ? json.protocol_count : null,
      drl_count: typeof json.drl_count === 'number' ? json.drl_count : null,
      error: null,
    };
  } catch (err) {
    return {
      online: false,
      url,
      error:
        err instanceof Error
          ? err.message
          : 'Acquire & Check Agent (:8091) unreachable',
    };
  }
}

export interface AcquireAgentCallResult {
  ok: boolean;
  offline: boolean;
  timedOut: boolean;
  statusCode?: number;
  payload?: AcquireCheckPayload;
  error?: string;
}

export interface AcquireDecisionCallResult {
  ok: boolean;
  offline: boolean;
  timedOut: boolean;
  statusCode?: number;
  data?: Record<string, unknown>;
  error?: string;
}

function normalizePayload(raw: AcquireCheckPayload): AcquireCheckPayload {
  return {
    ...raw,
    audit_trace: Array.isArray(raw.audit_trace) ? raw.audit_trace : [],
  };
}

function extractUpstreamError(status: number, text: string): string {
  if (!text) return `Acquire & Check Agent returned HTTP ${status}`;
  try {
    const parsed = JSON.parse(text) as { detail?: unknown; error?: unknown };
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
      return parsed.detail;
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error;
    }
  } catch {
    // non-JSON body
  }
  return `Acquire & Check Agent returned HTTP ${status}: ${text}`;
}

export async function recommendProtocol(
  body: Record<string, unknown>
): Promise<AcquireAgentCallResult> {
  const url = getAcquireCheckAgentUrl();
  try {
    const res = await fetch(`${url}/api/v1/protocol/recommend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        timedOut: false,
        statusCode: res.status,
        error: extractUpstreamError(res.status, text),
      };
    }

    const raw = (await res.json()) as AcquireCheckPayload;
    return {
      ok: true,
      offline: false,
      timedOut: false,
      statusCode: res.status,
      payload: normalizePayload(raw),
    };
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        ok: false,
        offline: false,
        timedOut: true,
        error:
          'Acquire & Check Agent timed out waiting for protocol recommendation (60s).',
      };
    }
    return {
      ok: false,
      offline: true,
      timedOut: false,
      error:
        err instanceof Error
          ? err.message
          : 'Acquire & Check Agent (:8091) unreachable',
    };
  }
}

export async function evaluateAcquisition(
  body: Record<string, unknown>
): Promise<AcquireAgentCallResult> {
  const url = getAcquireCheckAgentUrl();
  try {
    const res = await fetch(`${url}/api/v1/acquire/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        timedOut: false,
        statusCode: res.status,
        error: extractUpstreamError(res.status, text),
      };
    }

    const raw = (await res.json()) as AcquireCheckPayload;
    return {
      ok: true,
      offline: false,
      timedOut: false,
      statusCode: res.status,
      payload: normalizePayload(raw),
    };
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        ok: false,
        offline: false,
        timedOut: true,
        error:
          'Acquire & Check Agent timed out waiting for AI QC & Dose evaluation (120s).',
      };
    }
    return {
      ok: false,
      offline: true,
      timedOut: false,
      error:
        err instanceof Error
          ? err.message
          : 'Acquire & Check Agent (:8091) unreachable',
    };
  }
}

export async function sendAcquisitionDecision(
  threadId: string,
  input: {
    decision: 'sign_off' | 'request_repeat' | 'approve_protocol' | 'escalate';
    actor: string;
    actor_role: string;
    notes?: string | null;
  }
): Promise<AcquireDecisionCallResult> {
  const url = getAcquireCheckAgentUrl();
  try {
    const res = await fetch(
      `${url}/api/v1/acquisitions/${encodeURIComponent(threadId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: input.decision,
          actor: input.actor,
          actor_role: input.actor_role,
          notes: input.notes ?? null,
        }),
        signal: AbortSignal.timeout(30000),
        cache: 'no-store',
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        timedOut: false,
        statusCode: res.status,
        error: extractUpstreamError(res.status, text),
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    return {
      ok: true,
      offline: false,
      timedOut: false,
      statusCode: res.status,
      data,
    };
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        ok: false,
        offline: false,
        timedOut: true,
        error: 'Acquire & Check Agent timed out processing sign-off decision (30s).',
      };
    }
    return {
      ok: false,
      offline: true,
      timedOut: false,
      error:
        err instanceof Error
          ? err.message
          : 'Acquire & Check Agent (:8091) unreachable',
    };
  }
}

function computeAgeYears(dob: string | null | undefined): number | null {
  if (!dob?.trim()) return null;
  const parsed = new Date(dob);
  if (Number.isNaN(parsed.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - parsed.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - parsed.getUTCMonth();
  if (
    monthDiff < 0 ||
    (monthDiff === 0 && now.getUTCDate() < parsed.getUTCDate())
  ) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

function inferPregnantFlag(status: string | null | undefined): boolean | null {
  if (!status?.trim()) return null;
  const lower = status.trim().toLowerCase();
  if (
    lower.includes('positive') ||
    lower === 'pregnant' ||
    lower === 'yes'
  ) {
    return true;
  }
  if (
    lower.includes('negative') ||
    lower.includes('not pregnant') ||
    lower.includes('not applicable') ||
    lower === 'no'
  ) {
    return false;
  }
  return null;
}

export function buildAcquireOrderPayload(
  order: RadiologyOrder,
  patient?: Partial<Patient> | null
): Record<string, unknown> {
  const patientName = patient
    ? `${patient.legal_given_name || ''} ${patient.legal_family_name || ''}`.trim()
    : '';
  const ageYears = computeAgeYears(patient?.date_of_birth);
  const pregnantFlag = inferPregnantFlag(order.pregnancy_screening_status);
  const dlpNumeric = parseDoseDlp(order.tech_dose_dlp);

  return {
    record_id: order.record_id,
    accession_number: order.accession_number,
    mrn: order.mrn,
    study_instance_uid: order.study_instance_uid || null,
    patient_name: patientName,
    dob: patient?.date_of_birth || null,
    date_of_birth: patient?.date_of_birth || null,
    age: ageYears,
    sex: patient?.administrative_sex || null,
    administrative_sex: patient?.administrative_sex || null,
    modality: order.modality,
    body_site: order.body_site || null,
    body_part: order.body_site || null,
    laterality: order.laterality || null,
    procedure_code: order.requested_procedure_code || null,
    requested_procedure_code: order.requested_procedure_code || null,
    procedure_description: order.requested_procedure_description,
    requested_procedure_description: order.requested_procedure_description,
    clinical_indication: order.clinical_indication || '',
    indication: order.clinical_indication || '',
    priority: order.priority || 'Routine',
    contrast_planned: order.contrast_planned || 'N',
    allergy_status: order.allergy_status || '',
    contrast_reaction_history: order.contrast_reaction_history || '',
    pregnancy_status: order.pregnancy_screening_status || '',
    pregnancy_screening_status: order.pregnancy_screening_status || '',
    ...(pregnantFlag !== null ? { pregnant: pregnantFlag } : {}),
    accessibility_needs: order.accessibility_needs || '',
    transport_mode: order.transport_mode || '',
    scheduled_location: order.scheduled_location || '',
    station_ae: order.scheduled_station_ae_title || '',
    scheduled_station_ae_title: order.scheduled_station_ae_title || '',
    protocol_name: order.protocol_name || null,
    technologist_id: order.technologist_id || null,
    performed_start_date_time: order.performed_start_date_time || null,
    performed_end_date_time: order.performed_end_date_time || null,
    pacs_tier: order.pacs_tier || 'NONE',
    pacs_instance_count: order.pacs_instance_count ?? 0,
    tech_images_acquired: order.tech_images_acquired ?? null,
    tech_contrast_used: order.tech_contrast_used ?? null,
    tech_dose_dlp: order.tech_dose_dlp ?? null,
    dlp_mgycm: dlpNumeric,
    tech_notes: order.tech_notes ?? null,
  };
}

export function getPriorStudiesForPatient(
  db: Database.Database,
  mrn: string,
  excludeRecordId: string
): Array<Record<string, unknown>> {
  const rows = db
    .prepare(
      `SELECT
         o.record_id,
         o.accession_number,
         o.modality,
         o.body_site,
         o.laterality,
         o.requested_procedure_code,
         o.requested_procedure_description,
         o.order_status,
         o.order_date_time,
         o.performed_end_date_time,
         o.tech_dose_dlp,
         ac.dlp_mgycm AS recorded_dlp_mgycm
       FROM radiology_orders o
       LEFT JOIN acquire_check_records ac ON ac.record_id = o.record_id
       WHERE o.mrn = ?
         AND o.record_id != ?
         AND o.order_status != 'Cancelled'
       ORDER BY COALESCE(o.performed_end_date_time, o.order_date_time) DESC
       LIMIT 20`
    )
    .all(mrn, excludeRecordId) as Array<{
    record_id: string;
    accession_number: string;
    modality: string;
    body_site: string | null;
    laterality: string | null;
    requested_procedure_code: string | null;
    requested_procedure_description: string;
    order_status: string;
    order_date_time: string | null;
    performed_end_date_time: string | null;
    tech_dose_dlp: string | null;
    recorded_dlp_mgycm: number | null;
  }>;

  return rows.map((row) => ({
    record_id: row.record_id,
    accession_number: row.accession_number,
    modality: row.modality,
    body_site: row.body_site,
    laterality: row.laterality,
    requested_procedure_code: row.requested_procedure_code,
    requested_procedure_description: row.requested_procedure_description,
    order_status: row.order_status,
    order_date_time: row.order_date_time,
    performed_end_date_time: row.performed_end_date_time,
    dlp_mgycm: row.recorded_dlp_mgycm ?? parseDoseDlp(row.tech_dose_dlp),
    tech_dose_dlp: row.tech_dose_dlp,
  }));
}

export interface RawAcquireCheckRow {
  id: number;
  record_id: string;
  accession_number: string;
  thread_id: string | null;
  status: string;
  recommended_protocol_id: string | null;
  recommended_protocol_name: string | null;
  radiologist_approval_required: number;
  protocol_approval_status: string | null;
  qc_result: string | null;
  repeat_requested: number;
  dose_alert: number;
  dlp_mgycm: number | null;
  drl_dlp_mgycm: number | null;
  percent_of_drl: number | null;
  payload_json: string;
  signed_off_by: string | null;
  signed_off_at: string | null;
  created_at: string;
  updated_at: string;
}

export function hydrateAcquireCheckRow(
  row: RawAcquireCheckRow
): AcquireCheckRecord {
  let payload: AcquireCheckPayload | null = null;
  try {
    payload = JSON.parse(row.payload_json) as AcquireCheckPayload;
  } catch {
    payload = null;
  }

  return {
    id: row.id,
    record_id: row.record_id,
    accession_number: row.accession_number,
    thread_id: row.thread_id,
    status: normalizeAcquireStatus(row.status, 'PROTOCOL_ONLY'),
    recommended_protocol_id: row.recommended_protocol_id,
    recommended_protocol_name: row.recommended_protocol_name,
    radiologist_approval_required: row.radiologist_approval_required,
    protocol_approval_status: row.protocol_approval_status,
    qc_result: row.qc_result,
    repeat_requested: row.repeat_requested,
    dose_alert: row.dose_alert,
    dlp_mgycm: row.dlp_mgycm,
    drl_dlp_mgycm: row.drl_dlp_mgycm,
    percent_of_drl: row.percent_of_drl,
    payload_json: row.payload_json,
    payload,
    signed_off_by: row.signed_off_by,
    signed_off_at: row.signed_off_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function saveProtocolRecord(
  db: Database.Database,
  order: Pick<RadiologyOrder, 'record_id' | 'accession_number'>,
  payload: AcquireCheckPayload
): AcquireCheckRecord {
  const ts = nowIso();
  const normalized = normalizePayload({
    ...payload,
    status: 'PROTOCOL_ONLY',
  });
  const proto = normalized.protocol_support;
  const approvalRequired = proto?.radiologist_approval_required ? 1 : 0;
  const approvalStatus =
    proto?.approval_status ||
    (approvalRequired ? 'pending' : 'not_required');
  const payloadJson = JSON.stringify(normalized);

  db.prepare(
    `INSERT INTO acquire_check_records (
       record_id, accession_number, thread_id, status,
       recommended_protocol_id, recommended_protocol_name,
       radiologist_approval_required, protocol_approval_status,
       qc_result, repeat_requested, dose_alert,
       dlp_mgycm, drl_dlp_mgycm, percent_of_drl,
       payload_json, signed_off_by, signed_off_at,
       created_at, updated_at
     ) VALUES (?, ?, ?, 'PROTOCOL_ONLY', ?, ?, ?, ?, NULL, 0, 0, NULL, NULL, NULL, ?, NULL, NULL, ?, ?)
     ON CONFLICT(record_id) DO UPDATE SET
       accession_number = excluded.accession_number,
       thread_id = excluded.thread_id,
       status = 'PROTOCOL_ONLY',
       recommended_protocol_id = excluded.recommended_protocol_id,
       recommended_protocol_name = excluded.recommended_protocol_name,
       radiologist_approval_required = excluded.radiologist_approval_required,
       protocol_approval_status = excluded.protocol_approval_status,
       qc_result = NULL,
       repeat_requested = 0,
       dose_alert = 0,
       dlp_mgycm = NULL,
       drl_dlp_mgycm = NULL,
       percent_of_drl = NULL,
       payload_json = excluded.payload_json,
       signed_off_by = NULL,
       signed_off_at = NULL,
       updated_at = excluded.updated_at`
  ).run(
    order.record_id,
    order.accession_number,
    normalized.thread_id ?? null,
    proto?.recommended_protocol_id ?? null,
    proto?.recommended_protocol_name ?? null,
    approvalRequired,
    approvalStatus,
    payloadJson,
    ts,
    ts
  );

  const row = db
    .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
    .get(order.record_id) as RawAcquireCheckRow;
  return hydrateAcquireCheckRow(row);
}

export function saveAcquireEvaluateRecord(
  db: Database.Database,
  order: Pick<RadiologyOrder, 'record_id' | 'accession_number'>,
  payload: AcquireCheckPayload
): AcquireCheckRecord {
  const ts = nowIso();
  const existing = db
    .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
    .get(order.record_id) as RawAcquireCheckRow | undefined;

  let mergedPayload = normalizePayload(payload);
  // Preserve pre-scan radiologist protocol approval if the same protocol was already approved
  if (
    existing?.protocol_approval_status === 'approved' &&
    existing.recommended_protocol_id &&
    existing.recommended_protocol_id ===
      mergedPayload.protocol_support?.recommended_protocol_id &&
    mergedPayload.protocol_support?.approval_status !== 'approved'
  ) {
    let prevPayload: AcquireCheckPayload | null = null;
    try {
      prevPayload = JSON.parse(existing.payload_json) as AcquireCheckPayload;
    } catch {
      prevPayload = null;
    }
    mergedPayload = {
      ...mergedPayload,
      protocol_support: {
        ...mergedPayload.protocol_support,
        approval_status: 'approved',
        approved_by: prevPayload?.protocol_support?.approved_by ?? null,
        approved_at: prevPayload?.protocol_support?.approved_at ?? null,
      },
    };
  }

  const status = normalizeAcquireStatus(
    mergedPayload.status,
    'PENDING_SIGNOFF'
  );
  mergedPayload = { ...mergedPayload, status };

  const proto = mergedPayload.protocol_support;
  const qc = mergedPayload.acquisition_qc;
  const dose = mergedPayload.dose_stewardship;

  const approvalRequired = proto?.radiologist_approval_required ? 1 : 0;
  const approvalStatus =
    proto?.approval_status ||
    (approvalRequired ? 'pending' : 'not_required');
  const qcResult = qc?.result ?? null;
  const repeatRequested = qc?.repeat_requested ? 1 : 0;
  const doseAlert = dose?.alert ? 1 : 0;
  const dlpMgycm = toNullableNumber(dose?.dlp_mgycm);
  const drlDlpMgycm = toNullableNumber(dose?.drl_dlp_mgycm);
  const percentOfDrl = toNullableNumber(dose?.percent_of_drl);
  const payloadJson = JSON.stringify(mergedPayload);

  db.prepare(
    `INSERT INTO acquire_check_records (
       record_id, accession_number, thread_id, status,
       recommended_protocol_id, recommended_protocol_name,
       radiologist_approval_required, protocol_approval_status,
       qc_result, repeat_requested, dose_alert,
       dlp_mgycm, drl_dlp_mgycm, percent_of_drl,
       payload_json, signed_off_by, signed_off_at,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT(record_id) DO UPDATE SET
       accession_number = excluded.accession_number,
       thread_id = excluded.thread_id,
       status = excluded.status,
       recommended_protocol_id = excluded.recommended_protocol_id,
       recommended_protocol_name = excluded.recommended_protocol_name,
       radiologist_approval_required = excluded.radiologist_approval_required,
       protocol_approval_status = excluded.protocol_approval_status,
       qc_result = excluded.qc_result,
       repeat_requested = excluded.repeat_requested,
       dose_alert = excluded.dose_alert,
       dlp_mgycm = excluded.dlp_mgycm,
       drl_dlp_mgycm = excluded.drl_dlp_mgycm,
       percent_of_drl = excluded.percent_of_drl,
       payload_json = excluded.payload_json,
       signed_off_by = NULL,
       signed_off_at = NULL,
       updated_at = excluded.updated_at`
  ).run(
    order.record_id,
    order.accession_number,
    mergedPayload.thread_id ?? null,
    status,
    proto?.recommended_protocol_id ?? null,
    proto?.recommended_protocol_name ?? null,
    approvalRequired,
    approvalStatus,
    qcResult,
    repeatRequested,
    doseAlert,
    dlpMgycm,
    drlDlpMgycm,
    percentOfDrl,
    payloadJson,
    ts,
    ts
  );

  const row = db
    .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
    .get(order.record_id) as RawAcquireCheckRow;
  return hydrateAcquireCheckRow(row);
}

export function getAcquireCheckMapByRecordIds(
  db: Database.Database,
  recordIds: string[]
): Map<string, AcquireCheckRecord> {
  const map = new Map<string, AcquireCheckRecord>();
  const uniqueIds = Array.from(
    new Set(recordIds.map((id) => id.trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) return map;

  const chunkSize = 500;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT * FROM acquire_check_records WHERE record_id IN (${placeholders})`
      )
      .all(...chunk) as RawAcquireCheckRow[];
    for (const row of rows) {
      map.set(row.record_id, hydrateAcquireCheckRow(row));
    }
  }
  return map;
}
