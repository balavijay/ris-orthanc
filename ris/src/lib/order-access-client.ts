import type Database from 'better-sqlite3';
import { nowIso } from './date-utils';
import { getDb } from './db';
import { extractFloorTag, withFloorTag } from './room-floors';
import type {
  AiScheduleProposal,
  AiScheduleProposalPayload,
  AiScheduleProposalStatus,
  AiScheduleSlotOption,
  Encounter,
  OrderAccessAgentHealth,
  Patient,
  RadiologyOrder,
  RadiologyOrderWithContext,
} from './types';

const DEFAULT_ORDER_ACCESS_AGENT_URL = 'http://127.0.0.1:8090';

export function getOrderAccessAgentUrl(): string {
  try {
    const db = getDb();
    const row = db
      .prepare(
        "SELECT value FROM app_settings WHERE key = 'order_access_agent_url' LIMIT 1"
      )
      .get() as { value: string } | undefined;
    const configured = row?.value?.trim();
    if (configured) return configured.replace(/\/+$/, '');
  } catch {
    // ignore DB lookup failure and fall back to env/default
  }
  const envUrl = process.env.ORDER_ACCESS_AGENT_URL?.trim();
  return (envUrl || DEFAULT_ORDER_ACCESS_AGENT_URL).replace(/\/+$/, '');
}

function normalizeSlotOption(slot: AiScheduleSlotOption): AiScheduleSlotOption {
  const room = withFloorTag(slot.room || '');
  const floor = slot.floor?.trim() || extractFloorTag(room) || '1st floor';
  return {
    ...slot,
    room,
    floor,
  };
}

function normalizeProposalPayload(
  raw: AiScheduleProposalPayload
): AiScheduleProposalPayload {
  return {
    ...raw,
    proposed_slot: normalizeSlotOption(raw.proposed_slot),
    alternative_slots: Array.isArray(raw.alternative_slots)
      ? raw.alternative_slots.map(normalizeSlotOption)
      : [],
    audit_trace: Array.isArray(raw.audit_trace) ? raw.audit_trace : [],
  };
}

export async function getAgentHealth(): Promise<OrderAccessAgentHealth> {
  const url = getOrderAccessAgentUrl();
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
      service: typeof json.service === 'string' ? json.service : 'order-access-agent',
      port: typeof json.port === 'number' ? json.port : 8090,
      llm_mode: typeof json.llm_mode === 'string' ? json.llm_mode : 'rules_fallback',
      llm_model: typeof json.llm_model === 'string' ? json.llm_model : 'gpt-5',
      openai_configured:
        typeof json.openai_configured === 'boolean'
          ? json.openai_configured
          : undefined,
      checkpointer: typeof json.checkpointer === 'string' ? json.checkpointer : 'sqlite',
      pending_proposals:
        typeof json.pending_proposals === 'number' ? json.pending_proposals : 0,
      resource_count:
        typeof json.resource_count === 'number' ? json.resource_count : null,
      error: null,
    };
  } catch (err) {
    return {
      online: false,
      url,
      error:
        err instanceof Error ? err.message : 'Order & Access Agent unreachable',
    };
  }
}

export interface ProposeOccupiedSlot {
  date: string;
  time: string;
  room: string;
  ae_title?: string;
}

export interface ProposeScheduleRequest {
  order: Record<string, unknown>;
  target_date?: string;
  occupied_slots?: ProposeOccupiedSlot[];
  patient_recent_orders?: Array<Record<string, unknown>>;
  available_rooms?: Array<string | Record<string, unknown>>;
}

export interface ProposeScheduleResult {
  ok: boolean;
  offline: boolean;
  timedOut?: boolean;
  proposal?: AiScheduleProposalPayload;
  error?: string;
}

export interface ProposeBatchResult {
  ok: boolean;
  offline: boolean;
  timedOut?: boolean;
  proposals: AiScheduleProposalPayload[];
  error?: string;
}

export interface AgentDecisionResult {
  ok: boolean;
  offline: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /timeout|timed out|aborted/i.test(err.message)
  );
}

export async function proposeScheduleForOrder(
  req: ProposeScheduleRequest
): Promise<ProposeScheduleResult> {
  const url = getOrderAccessAgentUrl();
  try {
    const res = await fetch(`${url}/api/v1/schedule/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(120000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        timedOut: false,
        error: `Agent returned HTTP ${res.status}${text ? `: ${text}` : ''}`,
      };
    }

    const raw = (await res.json()) as AiScheduleProposalPayload;
    return {
      ok: true,
      offline: false,
      timedOut: false,
      proposal: normalizeProposalPayload(raw),
    };
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        ok: false,
        offline: false,
        timedOut: true,
        error:
          'Order & Access Agent timed out waiting for OpenAI LLM response. Please retry or set OPENAI_REASONING_EFFORT=minimal in order-access-agent/.env.',
      };
    }
    return {
      ok: false,
      offline: true,
      timedOut: false,
      error:
        err instanceof Error
          ? err.message
          : 'Order & Access Agent (:8090) unreachable',
    };
  }
}

export async function proposeScheduleBatch(
  items: ProposeScheduleRequest[]
): Promise<ProposeBatchResult> {
  const url = getOrderAccessAgentUrl();
  if (items.length === 0) {
    return { ok: true, offline: false, proposals: [] };
  }

  try {
    const res = await fetch(`${url}/api/v1/schedule/propose-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(180000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        timedOut: false,
        proposals: [],
        error: `Agent batch returned HTTP ${res.status}${text ? `: ${text}` : ''}`,
      };
    }

    const json = (await res.json()) as {
      proposals?: AiScheduleProposalPayload[];
    };
    const proposals = Array.isArray(json.proposals)
      ? json.proposals.map(normalizeProposalPayload)
      : [];
    return {
      ok: true,
      offline: false,
      timedOut: false,
      proposals,
    };
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        ok: false,
        offline: false,
        timedOut: true,
        proposals: [],
        error:
          'Order & Access Agent timed out waiting for OpenAI LLM batch response. Please retry or set OPENAI_REASONING_EFFORT=minimal in order-access-agent/.env.',
      };
    }
    return {
      ok: false,
      offline: true,
      timedOut: false,
      proposals: [],
      error:
        err instanceof Error
          ? err.message
          : 'Order & Access Agent (:8090) unreachable',
    };
  }
}

export async function sendAgentDecision(
  threadId: string,
  input: {
    decision: 'confirm' | 'modify' | 'reject';
    actor: string;
    modified_slot?: {
      date: string;
      time: string;
      room: string;
      ae_title?: string;
    } | null;
    notes?: string | null;
  }
): Promise<AgentDecisionResult> {
  const url = getOrderAccessAgentUrl();
  try {
    const res = await fetch(
      `${url}/api/v1/proposals/${encodeURIComponent(threadId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: input.decision,
          actor: input.actor,
          modified_slot: input.modified_slot
            ? {
                ...input.modified_slot,
                room: withFloorTag(input.modified_slot.room),
              }
            : null,
          notes: input.notes ?? null,
        }),
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        error: `Agent decision returned HTTP ${res.status}${text ? `: ${text}` : ''}`,
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    return {
      ok: true,
      offline: false,
      data,
    };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error:
        err instanceof Error
          ? err.message
          : 'Order & Access Agent (:8090) unreachable',
    };
  }
}

export interface RawAiProposalRow {
  id: number;
  record_id: string;
  accession_number: string;
  thread_id: string;
  status: string;
  proposed_date: string;
  proposed_time: string;
  proposed_room: string;
  proposed_ae_title: string;
  proposed_floor: string | null;
  completeness_status: string | null;
  readiness_status: string | null;
  confidence_score: number;
  rationale: string | null;
  payload_json: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export function hydrateAiProposalRow(
  row: RawAiProposalRow,
  order?: RadiologyOrderWithContext
): AiScheduleProposal {
  let payload: AiScheduleProposalPayload | null = null;
  try {
    payload = JSON.parse(row.payload_json) as AiScheduleProposalPayload;
  } catch {
    payload = null;
  }
  return {
    id: row.id,
    record_id: row.record_id,
    accession_number: row.accession_number,
    thread_id: row.thread_id,
    status: row.status as AiScheduleProposalStatus,
    proposed_date: row.proposed_date,
    proposed_time: row.proposed_time,
    proposed_room: row.proposed_room,
    proposed_ae_title: row.proposed_ae_title,
    proposed_floor: row.proposed_floor,
    completeness_status: row.completeness_status,
    readiness_status: row.readiness_status,
    confidence_score: row.confidence_score,
    rationale: row.rationale,
    payload_json: row.payload_json,
    payload,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(order ? { order } : {}),
  };
}

export function buildProject4OrderPayload(
  order: RadiologyOrder,
  patient?: Partial<Patient> | null,
  encounter?: Partial<Encounter> | null
): Record<string, unknown> {
  const mobility = [order.transport_mode, order.accessibility_needs]
    .filter((v) => v && v.trim() && v.trim().toLowerCase() !== 'none')
    .join(' ');

  return {
    record_id: order.record_id,
    accession_number: order.accession_number,
    mrn: order.mrn,
    patient_name: patient
      ? `${patient.legal_given_name || ''} ${patient.legal_family_name || ''}`.trim()
      : '',
    dob: patient?.date_of_birth || '',
    sex: patient?.administrative_sex || '',
    preferred_language: patient?.preferred_language || 'en',
    contact_preference: patient?.mobile_phone ? 'SMS' : 'Portal',
    modality: order.modality,
    procedure_code: order.requested_procedure_code || '',
    procedure_description: order.requested_procedure_description,
    body_site: order.body_site || '',
    laterality: order.laterality || null,
    contrast_planned: order.contrast_planned || 'N',
    clinical_indication: order.clinical_indication || '',
    referring_physician:
      order.referring_provider_name || order.ordering_provider_name || '',
    priority: order.priority || 'Routine',
    allergy_status: order.allergy_status || '',
    pregnancy_status: order.pregnancy_screening_status || '',
    auth_status: encounter?.authorization_status || '',
    auth_number: encounter?.authorization_number || null,
    facility: encounter?.facility_name || encounter?.facility_code || '',
    scheduled_location: order.scheduled_location || '',
    patient_class: encounter?.patient_class || '',
    mobility,
    transport_needs: order.transport_mode || '',
    order_date_time: order.order_date_time || null,
  };
}

export function getOccupiedSlots(
  db: Database.Database,
  targetDate?: string
): ProposeOccupiedSlot[] {
  const occupied: ProposeOccupiedSlot[] = [];

  const orderRows = db
    .prepare(
      targetDate
        ? `SELECT scheduled_date_time, scheduled_location, scheduled_station_ae_title
           FROM radiology_orders
           WHERE order_status != 'Cancelled'
             AND scheduled_date_time IS NOT NULL
             AND TRIM(scheduled_date_time) != ''
             AND substr(scheduled_date_time, 1, 10) = ?`
        : `SELECT scheduled_date_time, scheduled_location, scheduled_station_ae_title
           FROM radiology_orders
           WHERE order_status != 'Cancelled'
             AND scheduled_date_time IS NOT NULL
             AND TRIM(scheduled_date_time) != ''`
    )
    .all(...(targetDate ? [targetDate] : [])) as Array<{
    scheduled_date_time: string;
    scheduled_location: string | null;
    scheduled_station_ae_title: string | null;
  }>;

  for (const row of orderRows) {
    if (row.scheduled_date_time.length >= 16) {
      occupied.push({
        date: row.scheduled_date_time.slice(0, 10),
        time: row.scheduled_date_time.slice(11, 16),
        room: row.scheduled_location ? withFloorTag(row.scheduled_location) : '',
        ae_title: row.scheduled_station_ae_title || '',
      });
    }
  }

  const pendingRows = db
    .prepare(
      targetDate
        ? `SELECT proposed_date, proposed_time, proposed_room, proposed_ae_title
           FROM ai_schedule_proposals
           WHERE status = 'PENDING_CONFIRMATION' AND proposed_date = ?`
        : `SELECT proposed_date, proposed_time, proposed_room, proposed_ae_title
           FROM ai_schedule_proposals
           WHERE status = 'PENDING_CONFIRMATION'`
    )
    .all(...(targetDate ? [targetDate] : [])) as Array<{
    proposed_date: string;
    proposed_time: string;
    proposed_room: string;
    proposed_ae_title: string;
  }>;

  for (const row of pendingRows) {
    occupied.push({
      date: row.proposed_date,
      time: row.proposed_time.slice(0, 5),
      room: withFloorTag(row.proposed_room),
      ae_title: row.proposed_ae_title,
    });
  }

  return occupied;
}

export function getPatientRecentOrders(
  db: Database.Database,
  mrn: string,
  excludeRecordId: string
): Array<Record<string, unknown>> {
  return db
    .prepare(
      `SELECT record_id, accession_number, modality, body_site, laterality,
              requested_procedure_code, requested_procedure_description,
              order_status, order_date_time
       FROM radiology_orders
       WHERE mrn = ?
         AND record_id != ?
         AND order_status != 'Cancelled'
       ORDER BY order_date_time DESC
       LIMIT 10`
    )
    .all(mrn, excludeRecordId) as Array<Record<string, unknown>>;
}

export function saveAiProposal(
  db: Database.Database,
  order: Pick<RadiologyOrder, 'record_id' | 'accession_number'>,
  payload: AiScheduleProposalPayload
): RawAiProposalRow {
  const normalized = normalizeProposalPayload(payload);
  const slot = normalized.proposed_slot;
  const ts = nowIso();
  const floor = slot.floor || extractFloorTag(slot.room) || '1st floor';
  const room = withFloorTag(slot.room);
  const completenessStatus = normalized.completeness?.status || null;
  const readinessStatus = normalized.preparation?.readiness_status || null;
  const confidenceScore = Math.round(Number(slot.score) || 0);
  const rationale = slot.rationale || null;
  const payloadJson = JSON.stringify(normalized);

  db.transaction(() => {
    // Supersede any existing pending proposals for the same order
    db.prepare(
      `UPDATE ai_schedule_proposals
       SET status = 'REJECTED',
           reviewed_by = COALESCE(reviewed_by, 'system_superseded'),
           reviewed_at = COALESCE(reviewed_at, ?),
           updated_at = ?
       WHERE record_id = ?
         AND status = 'PENDING_CONFIRMATION'
         AND thread_id != ?`
    ).run(ts, ts, order.record_id, normalized.thread_id);

    db.prepare(
      `INSERT INTO ai_schedule_proposals (
         record_id, accession_number, thread_id, status,
         proposed_date, proposed_time, proposed_room, proposed_ae_title, proposed_floor,
         completeness_status, readiness_status, confidence_score, rationale, payload_json,
         reviewed_by, reviewed_at, created_at, updated_at
       ) VALUES (?, ?, ?, 'PENDING_CONFIRMATION', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         status = 'PENDING_CONFIRMATION',
         proposed_date = excluded.proposed_date,
         proposed_time = excluded.proposed_time,
         proposed_room = excluded.proposed_room,
         proposed_ae_title = excluded.proposed_ae_title,
         proposed_floor = excluded.proposed_floor,
         completeness_status = excluded.completeness_status,
         readiness_status = excluded.readiness_status,
         confidence_score = excluded.confidence_score,
         rationale = excluded.rationale,
         payload_json = excluded.payload_json,
         reviewed_by = NULL,
         reviewed_at = NULL,
         updated_at = excluded.updated_at`
    ).run(
      order.record_id,
      order.accession_number,
      normalized.thread_id,
      slot.date,
      slot.time.slice(0, 5),
      room,
      slot.ae_title,
      floor,
      completenessStatus,
      readinessStatus,
      confidenceScore,
      rationale,
      payloadJson,
      ts,
      ts
    );
  })();

  return db
    .prepare('SELECT * FROM ai_schedule_proposals WHERE thread_id = ? LIMIT 1')
    .get(normalized.thread_id) as RawAiProposalRow;
}
