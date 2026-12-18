import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  hydrateAcquireCheckRow,
  type RawAcquireCheckRow,
} from './acquire-check-client';
import { nowIso } from './date-utils';
import { getDb, writeAuditLog } from './db';
import {
  buildProject4OrderPayload,
  getOccupiedSlots,
  getOrderAccessAgentUrl,
  getPatientRecentOrders,
  proposeScheduleForOrder,
  saveAiProposal,
  type RawAiProposalRow,
} from './order-access-client';
import { getInternalBaseUrl, getViewerUrls } from './pacs-client';
import type {
  AiDraft,
  AiScheduleAuditTraceEntry,
  AiScheduleProposalPayload,
  Encounter,
  FollowUpAgentHealth,
  FollowUpAgentPayload,
  FollowUpCase,
  FollowUpComponentScores,
  FollowUpConfidenceBand,
  FollowUpDecisionAction,
  FollowUpEscalationEvent,
  FollowUpHardStop,
  FollowUpKpis,
  FollowUpOutcome,
  FollowUpPenalty,
  FollowUpScheduleSummary,
  FollowUpSignalOverrides,
  FollowUpStatus,
  PacsTier,
  Patient,
  RadiologyOrder,
  RadiologyReport,
} from './types';

const DEFAULT_FOLLOW_UP_AGENT_URL = 'http://127.0.0.1:8092';

export const VALID_FOLLOW_UP_STATUSES: ReadonlySet<FollowUpStatus> = new Set([
  'open',
  'scheduled',
  'awaiting_radiology',
  'escalated',
  'completed',
  'closed',
]);

export const VALID_CLOSURE_REASONS = [
  'Deceased',
  'Moved',
  'Declined',
  'Care transferred',
  'Follow-up exam completed and signed',
  'No further action required',
] as const;

export const VALID_PATIENT_CLOSURE_REASONS = [
  'Deceased',
  'Moved',
  'Declined',
  'Care transferred',
] as const;

const DEFAULT_COMPONENT_SCORES: FollowUpComponentScores = {
  model_confidence: 0,
  evidence_quality: 0,
  image_quality: 0,
  metadata_completeness: 0,
  image_report_agreement: 0,
  rule_applicability: 0,
  identity_integrity: 0,
};

export function getFollowUpAgentUrl(): string {
  try {
    const db = getDb();
    const row = db
      .prepare(
        "SELECT value FROM app_settings WHERE key = 'follow_up_close_agent_url' LIMIT 1"
      )
      .get() as { value: string } | undefined;
    const configured = row?.value?.trim();
    if (configured) return configured.replace(/\/+$/, '');
  } catch {
    // ignore DB lookup failure and fall back to env/default
  }
  const envUrl = process.env.FOLLOW_UP_CLOSE_AGENT_URL?.trim();
  return (envUrl || DEFAULT_FOLLOW_UP_AGENT_URL).replace(/\/+$/, '');
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /timeout|timed out|aborted/i.test(err.message)
  );
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function extractUpstreamError(status: number, text: string): string {
  if (!text) return `Follow-Up & Close Agent returned HTTP ${status}`;
  try {
    const parsed = JSON.parse(text) as { detail?: unknown; error?: unknown };
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
      return parsed.detail;
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error;
    }
  } catch {
    // ignore
  }
  return `Follow-Up & Close Agent returned HTTP ${status}: ${text}`;
}

export async function getFollowUpAgentHealth(): Promise<FollowUpAgentHealth> {
  const url = getFollowUpAgentUrl();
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
        typeof json.service === 'string'
          ? json.service
          : 'follow-up-close-agent',
      port: typeof json.port === 'number' ? json.port : 8092,
      llm_mode:
        typeof json.llm_mode === 'string' ? json.llm_mode : 'rules_fallback',
      llm_model: typeof json.llm_model === 'string' ? json.llm_model : 'gpt-5',
      openai_configured:
        typeof json.openai_configured === 'boolean'
          ? json.openai_configured
          : undefined,
      checkpointer:
        typeof json.checkpointer === 'string' ? json.checkpointer : 'sqlite',
      ruleset_id:
        typeof json.ruleset_id === 'string'
          ? json.ruleset_id
          : 'IFU-CONFIDENCE-POC-001',
      ruleset_version:
        typeof json.ruleset_version === 'string' ? json.ruleset_version : '1.0.0',
      pending_cases:
        typeof json.pending_cases === 'number' ? json.pending_cases : null,
      error: null,
    };
  } catch (err) {
    return {
      online: false,
      url,
      error:
        err instanceof Error
          ? err.message
          : 'Follow-Up & Close Agent (:8092) unreachable',
    };
  }
}

export async function getFollowUpRules(): Promise<Record<string, unknown> | null> {
  const url = getFollowUpAgentUrl();
  try {
    const res = await fetch(`${url}/api/v1/rules`, {
      signal: AbortSignal.timeout(2500),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface RawFollowUpCaseRow {
  case_id: string;
  thread_id: string;
  row_version: number;
  record_id: string;
  report_id: string | null;
  accession_number: string;
  mrn: string;
  study_instance_uid: string | null;
  evidence_sentence: string | null;
  evidence_start: number | null;
  evidence_end: number | null;
  finding: string;
  location: string | null;
  size_value: number | null;
  size_unit: string | null;
  next_exam: string | null;
  next_exam_modality: string | null;
  interval_value: number | null;
  interval_unit: string | null;
  recommended_action_text: string | null;
  guideline: string | null;
  urgent_flag: number;
  needs_human_review: number;
  human_review_reasons_json: string | null;
  comparison_status: string | null;
  prior_accession: string | null;
  prior_size: string | null;
  confidence_score: number;
  confidence_band: string;
  component_scores_json: string;
  penalties_applied_json: string;
  hard_stops_triggered_json: string;
  recommended_workflow_action: string;
  approval_enabled: number;
  model_version_id: string | null;
  ruleset_id: string | null;
  ruleset_version: string | null;
  evidence_ids_json: string | null;
  calculation_timestamp: string | null;
  correlation_id: string | null;
  case_priority: string | null;
  ui_color: string | null;
  suggested_outcome: string | null;
  final_outcome: string | null;
  decision_action: string | null;
  evidence_reviewed: number;
  evidence_reviewed_by: string | null;
  evidence_reviewed_at: string | null;
  decided_by: string | null;
  decided_role: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  outcome_change_reason: string | null;
  rejection_reason_code: string | null;
  escalation_reason_code: string | null;
  target_review_role: string | null;
  follow_up_order_id: string | null;
  follow_up_accession_number: string | null;
  follow_up_schedule_thread_id: string | null;
  addendum_requested: number;
  addendum_request_note: string | null;
  reminders_sent: number;
  contact_preference: string | null;
  status: string;
  owner_role: string | null;
  owner_name: string | null;
  referring_provider: string | null;
  due_date: string | null;
  overdue: number;
  days_overdue: number;
  escalation_level: number;
  escalation_history_json: string | null;
  closure_reason: string | null;
  closed_at: string | null;
  review_duration_ms: number | null;
  payload_json: string;
  created_at: string;
  updated_at: string;
  // Optional joined context columns
  legal_family_name?: string | null;
  legal_given_name?: string | null;
  date_of_birth?: string | null;
  administrative_sex?: string | null;
  modality?: string | null;
  requested_procedure_description?: string | null;
  pacs_tier?: string | null;
  signed_date_time?: string | null;
  radiologist_name?: string | null;
  report_status?: string | null;
}

export const FOLLOW_UP_CASE_WITH_CONTEXT_SELECT = `
  SELECT
    f.*,
    p.legal_family_name,
    p.legal_given_name,
    p.date_of_birth,
    p.administrative_sex,
    o.modality,
    o.requested_procedure_description,
    o.pacs_tier,
    r.signed_date_time,
    r.radiologist_name,
    r.report_status
  FROM follow_up_cases f
  LEFT JOIN patients p ON p.mrn = f.mrn
  LEFT JOIN radiology_orders o ON o.record_id = f.record_id
  LEFT JOIN radiology_reports r ON r.report_id = f.report_id
`;

export function hydrateFollowUpCaseRow(
  row: RawFollowUpCaseRow,
  followUpSchedule: FollowUpScheduleSummary | null = null
): FollowUpCase {
  const compRaw = safeJsonParse<Partial<FollowUpComponentScores>>(
    row.component_scores_json,
    {}
  );
  const component_scores: FollowUpComponentScores = {
    model_confidence: Number(compRaw.model_confidence ?? 0),
    evidence_quality: Number(compRaw.evidence_quality ?? 0),
    image_quality: Number(compRaw.image_quality ?? 0),
    metadata_completeness: Number(compRaw.metadata_completeness ?? 0),
    image_report_agreement: Number(compRaw.image_report_agreement ?? 0),
    rule_applicability: Number(compRaw.rule_applicability ?? 0),
    identity_integrity: Number(compRaw.identity_integrity ?? 0),
  };

  const human_review_reasons = safeJsonParse<string[]>(
    row.human_review_reasons_json,
    []
  );
  const penalties_applied = safeJsonParse<FollowUpPenalty[]>(
    row.penalties_applied_json,
    []
  );
  const hard_stops_triggered = safeJsonParse<FollowUpHardStop[]>(
    row.hard_stops_triggered_json,
    []
  );
  const evidence_ids = safeJsonParse<string[]>(row.evidence_ids_json, []);
  const escalation_history = safeJsonParse<FollowUpEscalationEvent[]>(
    row.escalation_history_json,
    []
  );
  const payload = safeJsonParse<FollowUpAgentPayload | null>(
    row.payload_json,
    null
  );

  const patientName =
    row.legal_given_name || row.legal_family_name
      ? `${row.legal_given_name || ''} ${row.legal_family_name || ''}`.trim()
      : undefined;

  const pacsTier = (row.pacs_tier || 'NONE') as PacsTier;
  const status = VALID_FOLLOW_UP_STATUSES.has(row.status as FollowUpStatus)
    ? (row.status as FollowUpStatus)
    : 'open';

  return {
    case_id: row.case_id,
    thread_id: row.thread_id,
    row_version: row.row_version ?? 1,
    record_id: row.record_id,
    report_id: row.report_id,
    accession_number: row.accession_number,
    mrn: row.mrn,
    study_instance_uid: row.study_instance_uid,
    evidence_sentence: row.evidence_sentence,
    evidence_start: row.evidence_start,
    evidence_end: row.evidence_end,
    finding: row.finding,
    location: row.location,
    size_value: row.size_value,
    size_unit: row.size_unit,
    next_exam: row.next_exam,
    next_exam_modality: row.next_exam_modality,
    interval_value: row.interval_value,
    interval_unit: row.interval_unit,
    recommended_action_text: row.recommended_action_text,
    guideline: row.guideline,
    urgent_flag: row.urgent_flag ?? 0,
    needs_human_review: row.needs_human_review ?? 0,
    human_review_reasons_json: row.human_review_reasons_json,
    human_review_reasons,
    comparison_status: row.comparison_status,
    prior_accession: row.prior_accession,
    prior_size: row.prior_size,
    confidence_score: Number(row.confidence_score ?? 0),
    confidence_band: row.confidence_band as FollowUpConfidenceBand,
    component_scores_json: row.component_scores_json,
    component_scores,
    penalties_applied_json: row.penalties_applied_json,
    penalties_applied,
    hard_stops_triggered_json: row.hard_stops_triggered_json,
    hard_stops_triggered,
    recommended_workflow_action: row.recommended_workflow_action,
    approval_enabled: row.approval_enabled ?? 0,
    model_version_id: row.model_version_id,
    ruleset_id: row.ruleset_id,
    ruleset_version: row.ruleset_version,
    evidence_ids_json: row.evidence_ids_json,
    evidence_ids,
    calculation_timestamp: row.calculation_timestamp,
    correlation_id: row.correlation_id,
    case_priority: row.case_priority,
    ui_color: row.ui_color,
    suggested_outcome: row.suggested_outcome,
    final_outcome: row.final_outcome,
    decision_action: row.decision_action,
    evidence_reviewed: row.evidence_reviewed ?? 0,
    evidence_reviewed_by: row.evidence_reviewed_by,
    evidence_reviewed_at: row.evidence_reviewed_at,
    decided_by: row.decided_by,
    decided_role: row.decided_role,
    decided_at: row.decided_at,
    decision_reason: row.decision_reason,
    outcome_change_reason: row.outcome_change_reason,
    rejection_reason_code: row.rejection_reason_code,
    escalation_reason_code: row.escalation_reason_code,
    target_review_role: row.target_review_role,
    follow_up_order_id: row.follow_up_order_id,
    follow_up_accession_number: row.follow_up_accession_number,
    follow_up_schedule_thread_id: row.follow_up_schedule_thread_id,
    follow_up_schedule: followUpSchedule,
    addendum_requested: row.addendum_requested ?? 0,
    addendum_request_note: row.addendum_request_note,
    reminders_sent: row.reminders_sent ?? 0,
    contact_preference: row.contact_preference,
    status,
    owner_role: row.owner_role,
    owner_name: row.owner_name,
    referring_provider: row.referring_provider,
    due_date: row.due_date,
    overdue: row.overdue ?? 0,
    days_overdue: row.days_overdue ?? 0,
    escalation_level: row.escalation_level ?? 0,
    escalation_history_json: row.escalation_history_json,
    escalation_history,
    closure_reason: row.closure_reason,
    closed_at: row.closed_at,
    review_duration_ms: row.review_duration_ms,
    payload_json: row.payload_json,
    payload,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(patientName ? { patient_name: patientName } : {}),
    ...(row.date_of_birth !== undefined ? { date_of_birth: row.date_of_birth } : {}),
    ...(row.administrative_sex !== undefined
      ? { administrative_sex: row.administrative_sex }
      : {}),
    ...(row.modality ? { modality: row.modality } : {}),
    ...(row.requested_procedure_description
      ? { requested_procedure_description: row.requested_procedure_description }
      : {}),
    ...(row.signed_date_time !== undefined
      ? { signed_date_time: row.signed_date_time }
      : {}),
    ...(row.radiologist_name !== undefined
      ? { radiologist_name: row.radiologist_name }
      : {}),
    ...(row.report_status !== undefined ? { report_status: row.report_status } : {}),
    viewer_urls: getViewerUrls(pacsTier, row.study_instance_uid, null, {
      mrn: row.mrn,
      accessionNumber: row.accession_number,
    }),
  };
}

function attachFollowUpSchedules(
  db: Database.Database,
  cases: FollowUpCase[]
): FollowUpCase[] {
  if (cases.length === 0) return cases;

  const orderIds = Array.from(
    new Set(
      cases
        .map((c) => c.follow_up_order_id?.trim())
        .filter((v): v is string => Boolean(v))
    )
  );
  const threadIds = Array.from(
    new Set(
      cases
        .map((c) => c.follow_up_schedule_thread_id?.trim())
        .filter((v): v is string => Boolean(v))
    )
  );

  if (orderIds.length === 0 && threadIds.length === 0) {
    return cases.map((c) => ({ ...c, follow_up_schedule: null }));
  }

  const orderMap = new Map<
    string,
    {
      record_id: string;
      order_status: string;
      scheduled_date_time: string | null;
      scheduled_location: string | null;
    }
  >();
  if (orderIds.length > 0) {
    const placeholders = orderIds.map(() => '?').join(',');
    const orderRows = db
      .prepare(
        `SELECT record_id, order_status, scheduled_date_time, scheduled_location
         FROM radiology_orders
         WHERE record_id IN (${placeholders})`
      )
      .all(...orderIds) as Array<{
      record_id: string;
      order_status: string;
      scheduled_date_time: string | null;
      scheduled_location: string | null;
    }>;
    for (const r of orderRows) {
      orderMap.set(r.record_id, r);
    }
  }

  const propByRecordId = new Map<string, RawAiProposalRow>();
  const propByThreadId = new Map<string, RawAiProposalRow>();
  const propConds: string[] = [];
  const propParams: string[] = [];
  if (orderIds.length > 0) {
    propConds.push(`record_id IN (${orderIds.map(() => '?').join(',')})`);
    propParams.push(...orderIds);
  }
  if (threadIds.length > 0) {
    propConds.push(`thread_id IN (${threadIds.map(() => '?').join(',')})`);
    propParams.push(...threadIds);
  }
  if (propConds.length > 0) {
    const propRows = db
      .prepare(
        `SELECT * FROM ai_schedule_proposals
         WHERE ${propConds.join(' OR ')}
         ORDER BY id DESC`
      )
      .all(...propParams) as RawAiProposalRow[];
    for (const p of propRows) {
      if (!propByRecordId.has(p.record_id)) {
        propByRecordId.set(p.record_id, p);
      }
      if (!propByThreadId.has(p.thread_id)) {
        propByThreadId.set(p.thread_id, p);
      }
    }
  }

  return cases.map((c) => {
    const linkedOrder = c.follow_up_order_id
      ? orderMap.get(c.follow_up_order_id)
      : undefined;
    const prop =
      (c.follow_up_order_id
        ? propByRecordId.get(c.follow_up_order_id)
        : undefined) ||
      (c.follow_up_schedule_thread_id
        ? propByThreadId.get(c.follow_up_schedule_thread_id)
        : undefined);

    let summary: FollowUpScheduleSummary | null = null;
    if (prop) {
      summary = {
        proposal_id: prop.id,
        thread_id: prop.thread_id,
        status: prop.status,
        proposed_date: prop.proposed_date,
        proposed_time: prop.proposed_time,
        proposed_room: prop.proposed_room,
        proposed_ae_title: prop.proposed_ae_title,
        proposed_floor: prop.proposed_floor,
        confidence_score: prop.confidence_score,
        rationale: prop.rationale,
        order_status: linkedOrder?.order_status ?? null,
        scheduled_date_time: linkedOrder?.scheduled_date_time ?? null,
        scheduled_location: linkedOrder?.scheduled_location ?? null,
      };
    } else if (linkedOrder && linkedOrder.scheduled_date_time) {
      summary = {
        proposal_id: null,
        thread_id: c.follow_up_schedule_thread_id,
        status: linkedOrder.order_status,
        proposed_date: linkedOrder.scheduled_date_time.slice(0, 10),
        proposed_time: linkedOrder.scheduled_date_time.slice(11, 16) || null,
        proposed_room: linkedOrder.scheduled_location,
        proposed_ae_title: null,
        proposed_floor: null,
        confidence_score: null,
        rationale: null,
        order_status: linkedOrder.order_status,
        scheduled_date_time: linkedOrder.scheduled_date_time,
        scheduled_location: linkedOrder.scheduled_location,
      };
    }

    return {
      ...c,
      follow_up_schedule: summary,
    };
  });
}

export function getFollowUpCaseById(
  db: Database.Database,
  caseId: string
): FollowUpCase | null {
  const row = db
    .prepare(
      `${FOLLOW_UP_CASE_WITH_CONTEXT_SELECT} WHERE f.case_id = ? LIMIT 1`
    )
    .get(caseId) as RawFollowUpCaseRow | undefined;
  if (!row) return null;
  return attachFollowUpSchedules(db, [hydrateFollowUpCaseRow(row)])[0];
}

export function getFollowUpCaseByRecordId(
  db: Database.Database,
  recordId: string
): FollowUpCase | null {
  const row = db
    .prepare(
      `${FOLLOW_UP_CASE_WITH_CONTEXT_SELECT} WHERE f.record_id = ? ORDER BY f.updated_at DESC LIMIT 1`
    )
    .get(recordId) as RawFollowUpCaseRow | undefined;
  if (!row) return null;
  return attachFollowUpSchedules(db, [hydrateFollowUpCaseRow(row)])[0];
}

export function getFollowUpCaseMapByRecordIds(
  db: Database.Database,
  recordIds: string[]
): Map<string, FollowUpCase> {
  const map = new Map<string, FollowUpCase>();
  const uniqueIds = Array.from(
    new Set(recordIds.map((id) => id.trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) return map;

  const hydratedList: FollowUpCase[] = [];
  const chunkSize = 500;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `${FOLLOW_UP_CASE_WITH_CONTEXT_SELECT}
         WHERE f.record_id IN (${placeholders})
         ORDER BY f.updated_at DESC`
      )
      .all(...chunk) as RawFollowUpCaseRow[];
    for (const row of rows) {
      if (!map.has(row.record_id)) {
        const hydrated = hydrateFollowUpCaseRow(row);
        map.set(row.record_id, hydrated);
        hydratedList.push(hydrated);
      }
    }
  }
  const enriched = attachFollowUpSchedules(db, hydratedList);
  for (const item of enriched) {
    map.set(item.record_id, item);
  }
  return map;
}

export function listFollowUpCases(
  db: Database.Database,
  filters?: {
    band?: string;
    status?: string;
    overdue?: boolean;
    search?: string;
  }
): FollowUpCase[] {
  const conds: string[] = [];
  const params: unknown[] = [];

  if (filters?.band && filters.band !== 'ALL') {
    conds.push('f.confidence_band = ?');
    params.push(filters.band.toUpperCase());
  }
  if (filters?.status && filters.status !== 'ALL') {
    conds.push('f.status = ?');
    params.push(filters.status.toLowerCase());
  }
  if (filters?.overdue) {
    conds.push('f.overdue = 1');
  }
  if (filters?.search?.trim()) {
    const like = `%${filters.search.trim()}%`;
    conds.push(
      `(f.case_id LIKE ? OR f.mrn LIKE ? OR f.accession_number LIKE ? OR f.finding LIKE ? OR f.guideline LIKE ? OR p.legal_family_name LIKE ? OR p.legal_given_name LIKE ?)`
    );
    params.push(like, like, like, like, like, like, like);
  }

  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `${FOLLOW_UP_CASE_WITH_CONTEXT_SELECT}
       ${where}
       ORDER BY
         f.overdue DESC,
         f.urgent_flag DESC,
         CASE f.status
           WHEN 'escalated' THEN 1
           WHEN 'open' THEN 2
           WHEN 'awaiting_radiology' THEN 3
           WHEN 'scheduled' THEN 4
           WHEN 'completed' THEN 5
           ELSE 6
         END ASC,
         f.created_at DESC`
    )
    .all(...params) as RawFollowUpCaseRow[];

  return attachFollowUpSchedules(db, rows.map((r) => hydrateFollowUpCaseRow(r)));
}

export function computeFollowUpKpis(db: Database.Database): FollowUpKpis {
  const rows = db
    .prepare('SELECT * FROM follow_up_cases')
    .all() as RawFollowUpCaseRow[];

  const band_counts = { HIGH: 0, MEDIUM: 0, LOW: 0, VERY_LOW: 0 };
  let open_pending_review = 0;
  let scheduled_count = 0;
  let awaiting_radiology_count = 0;
  let escalated_count = 0;
  let completed_count = 0;
  let closed_count = 0;
  let hard_stop_count = 0;
  let blocked_approval_count = 0;
  let overdue_count = 0;
  let decided_count = 0;
  let override_count = 0;
  let review_duration_sum = 0;
  let review_duration_n = 0;

  for (const r of rows) {
    if (r.confidence_band in band_counts) {
      band_counts[r.confidence_band as FollowUpConfidenceBand] += 1;
    }
    if (r.status === 'open') open_pending_review += 1;
    else if (r.status === 'scheduled') scheduled_count += 1;
    else if (r.status === 'awaiting_radiology') awaiting_radiology_count += 1;
    else if (r.status === 'escalated') escalated_count += 1;
    else if (r.status === 'completed') completed_count += 1;
    else if (r.status === 'closed') closed_count += 1;

    const hs = safeJsonParse<FollowUpHardStop[]>(r.hard_stops_triggered_json, []);
    if (hs.length > 0) hard_stop_count += 1;
    if (r.approval_enabled === 0) blocked_approval_count += 1;
    if (r.overdue === 1) overdue_count += 1;

    if (r.decided_at) {
      decided_count += 1;
      if (
        r.final_outcome &&
        r.suggested_outcome &&
        r.final_outcome !== r.suggested_outcome
      ) {
        override_count += 1;
      }
      if (
        typeof r.review_duration_ms === 'number' &&
        Number.isFinite(r.review_duration_ms)
      ) {
        review_duration_sum += r.review_duration_ms;
        review_duration_n += 1;
      }
    }
  }

  const total_cases = rows.length;
  const on_time_rate_pct =
    total_cases > 0
      ? Math.round(((total_cases - overdue_count) / total_cases) * 1000) / 10
      : 100;
  const override_rate_pct =
    decided_count > 0
      ? Math.round((override_count / decided_count) * 1000) / 10
      : 0;

  return {
    total_cases,
    open_pending_review,
    scheduled_count,
    awaiting_radiology_count,
    escalated_count,
    completed_count,
    closed_count,
    band_counts,
    hard_stop_count,
    blocked_approval_count,
    overdue_count,
    on_time_rate_pct,
    override_rate_pct,
    avg_review_duration_ms:
      review_duration_n > 0 ? Math.round(review_duration_sum / review_duration_n) : null,
  };
}

function orthancAuthHeader(): string {
  const user = process.env.ORTHANC_SERVICE_USER || 'ris_service';
  const pass = process.env.ORTHANC_SERVICE_PASSWORD || 'RisSync@123';
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

async function fetchBestEffortOrthancMetadata(
  order: RadiologyOrder,
  encounter?: Encounter | null
): Promise<Record<string, unknown>> {
  const baseMeta: Record<string, unknown> = {
    study_instance_uid: order.study_instance_uid || '',
    accession_number: order.accession_number || '',
    mrn: order.mrn || '',
    modality: order.modality || '',
    study_date: (
      order.performed_end_date_time ||
      order.order_date_time ||
      ''
    ).slice(0, 10),
    facility_id: encounter?.facility_code || '',
    study_description: order.requested_procedure_description || '',
    body_part_examined: order.body_site || '',
  };

  if (order.pacs_tier === 'NONE' && !order.study_instance_uid) {
    return baseMeta;
  }

  const tier: 'ACTIVE' | 'ARCHIVE' =
    order.pacs_tier === 'ARCHIVE' ? 'ARCHIVE' : 'ACTIVE';
  const base = getInternalBaseUrl(tier);

  try {
    const query: Record<string, string> = order.study_instance_uid
      ? { StudyInstanceUID: order.study_instance_uid }
      : { AccessionNumber: order.accession_number };

    const findRes = await fetch(`${base}/tools/find`, {
      method: 'POST',
      headers: {
        Authorization: orthancAuthHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        Level: 'Study',
        Query: query,
        Expand: true,
      }),
      signal: AbortSignal.timeout(1000),
      cache: 'no-store',
    });

    if (!findRes.ok) {
      return baseMeta;
    }

    const matches = (await findRes.json()) as Array<{
      ID: string;
      MainDicomTags?: Record<string, string>;
      PatientMainDicomTags?: Record<string, string>;
      Series?: string[];
    }>;

    if (!matches.length) {
      if (order.pacs_tier !== 'NONE') {
        return {
          ...baseMeta,
          available: false,
          source_instance_unavailable: true,
        };
      }
      return baseMeta;
    }

    const study = matches[0];
    const studyTags = study.MainDicomTags || {};
    const patTags = study.PatientMainDicomTags || {};
    let seriesInstanceUid = '';
    let sopInstanceUid = '';
    let bodyPartExamined = baseMeta.body_part_examined as string;
    let instanceCount = 0;

    try {
      const seriesRes = await fetch(`${base}/studies/${study.ID}/series`, {
        headers: { Authorization: orthancAuthHeader() },
        signal: AbortSignal.timeout(1000),
        cache: 'no-store',
      });
      if (seriesRes.ok) {
        const seriesList = (await seriesRes.json()) as Array<{
          ID: string;
          MainDicomTags?: Record<string, string>;
          Instances?: string[];
        }>;
        if (seriesList.length > 0) {
          const firstSeries = seriesList[0];
          seriesInstanceUid =
            firstSeries.MainDicomTags?.SeriesInstanceUID || '';
          bodyPartExamined =
            firstSeries.MainDicomTags?.BodyPartExamined || bodyPartExamined;
          for (const s of seriesList) {
            instanceCount += Array.isArray(s.Instances) ? s.Instances.length : 0;
          }
          if (firstSeries.Instances && firstSeries.Instances.length > 0) {
            const instRes = await fetch(
              `${base}/instances/${firstSeries.Instances[0]}/simplified-tags`,
              {
                headers: { Authorization: orthancAuthHeader() },
                signal: AbortSignal.timeout(1000),
                cache: 'no-store',
              }
            );
            if (instRes.ok) {
              const tags = (await instRes.json()) as Record<string, string>;
              sopInstanceUid = tags.SOPInstanceUID || '';
            }
          }
        }
      }
    } catch {
      // ignore sub-query timeout within 1s budget
    }

    return {
      ...baseMeta,
      available: instanceCount > 0 || order.pacs_instance_count > 0,
      source_instance_unavailable:
        instanceCount === 0 && order.pacs_instance_count === 0,
      orthanc_study_id: study.ID,
      study_instance_uid:
        studyTags.StudyInstanceUID || baseMeta.study_instance_uid,
      series_instance_uid: seriesInstanceUid,
      sop_instance_uid: sopInstanceUid,
      accession_number: studyTags.AccessionNumber || baseMeta.accession_number,
      mrn: patTags.PatientID || baseMeta.mrn,
      study_date: studyTags.StudyDate || baseMeta.study_date,
      facility_id:
        studyTags.InstitutionName || (baseMeta.facility_id as string) || '',
      study_description:
        studyTags.StudyDescription || baseMeta.study_description,
      body_part_examined: bodyPartExamined,
      instance_count: instanceCount,
      series_count: Array.isArray(study.Series) ? study.Series.length : 0,
    };
  } catch {
    return baseMeta;
  }
}

export interface ExtractionContext {
  report: RadiologyReport;
  order: RadiologyOrder;
  patient: Patient | null;
  encounter: Encounter | null;
  ai_draft: AiDraft | null;
  acquire_check: ReturnType<typeof hydrateAcquireCheckRow> | null;
  prior_studies: Array<Record<string, unknown>>;
  existing_cases: Array<Record<string, unknown>>;
  pacs_metadata: Record<string, unknown>;
}

export async function buildExtractionContext(
  db: Database.Database,
  reportId: string
): Promise<ExtractionContext | null> {
  const report = db
    .prepare('SELECT * FROM radiology_reports WHERE report_id = ? LIMIT 1')
    .get(reportId) as RadiologyReport | undefined;
  if (!report) return null;

  const order = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
    .get(report.record_id) as RadiologyOrder | undefined;
  if (!order) return null;

  const patient =
    (db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(order.mrn) as Patient | undefined) ?? null;

  const encounter =
    (db
      .prepare('SELECT * FROM encounters WHERE encounter_id = ? LIMIT 1')
      .get(order.encounter_id) as Encounter | undefined) ?? null;

  const aiDraftRaw = db
    .prepare('SELECT * FROM ai_drafts WHERE record_id = ? LIMIT 1')
    .get(order.record_id) as Record<string, unknown> | undefined;
  const ai_draft = aiDraftRaw
    ? ({
        ...aiDraftRaw,
        findings: safeJsonParse(String(aiDraftRaw.findings_json || '[]'), []),
      } as unknown as AiDraft)
    : null;

  const acquireRaw = db
    .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
    .get(order.record_id) as RawAcquireCheckRow | undefined;
  const acquire_check = acquireRaw ? hydrateAcquireCheckRow(acquireRaw) : null;

  const priorRows = db
    .prepare(
      `SELECT o.record_id, o.accession_number, o.modality, o.body_site,
              o.requested_procedure_description, o.order_date_time,
              o.performed_end_date_time, r.findings, r.impression, r.signed_date_time
       FROM radiology_orders o
       LEFT JOIN radiology_reports r ON r.record_id = o.record_id
       WHERE o.mrn = ? AND o.record_id != ? AND o.order_status != 'Cancelled'
       ORDER BY COALESCE(o.performed_end_date_time, o.order_date_time) DESC
       LIMIT 10`
    )
    .all(order.mrn, order.record_id) as Array<Record<string, unknown>>;

  const existingCases = db
    .prepare(
      `SELECT case_id, thread_id, report_id, record_id, accession_number, mrn,
              finding, guideline, status, due_date, created_at
       FROM follow_up_cases
       WHERE mrn = ? AND status NOT IN ('completed', 'closed')
       ORDER BY created_at DESC`
    )
    .all(order.mrn) as Array<Record<string, unknown>>;

  const pacs_metadata = await fetchBestEffortOrthancMetadata(order, encounter);

  return {
    report,
    order,
    patient,
    encounter,
    ai_draft,
    acquire_check,
    prior_studies: priorRows,
    existing_cases: existingCases,
    pacs_metadata,
  };
}

export function addIntervalToDate(
  baseDateStr: string | null | undefined,
  intervalValue: number | null | undefined,
  intervalUnit: string | null | undefined
): string {
  const base =
    baseDateStr && /^\d{4}-\d{2}-\d{2}/.test(baseDateStr)
      ? new Date(`${baseDateStr.slice(0, 10)}T00:00:00Z`)
      : new Date();
  const safeBase = Number.isNaN(base.getTime()) ? new Date() : base;
  const val = typeof intervalValue === 'number' && intervalValue > 0 ? intervalValue : 6;
  const unit = (intervalUnit || 'months').toLowerCase();

  const dt = new Date(safeBase.getTime());
  if (unit.startsWith('day')) {
    dt.setUTCDate(dt.getUTCDate() + val);
  } else if (unit.startsWith('week')) {
    dt.setUTCDate(dt.getUTCDate() + val * 7);
  } else if (unit.startsWith('year')) {
    dt.setUTCFullYear(dt.getUTCFullYear() + val);
  } else {
    dt.setUTCMonth(dt.getUTCMonth() + val);
  }
  return dt.toISOString().slice(0, 10);
}

export function intervalToMonths(
  intervalValue: number | null | undefined,
  intervalUnit: string | null | undefined
): number {
  const val = typeof intervalValue === 'number' && intervalValue > 0 ? intervalValue : 6;
  const unit = (intervalUnit || 'months').toLowerCase();
  if (unit.startsWith('year')) return val * 12;
  if (unit.startsWith('week')) return Math.max(1, Math.round(val / 4));
  if (unit.startsWith('day')) return Math.max(1, Math.round(val / 30));
  return val;
}

export function inferModalityFromExam(
  examName: string | null | undefined,
  explicitModality: string | null | undefined,
  fallback = 'CT'
): string {
  const exp = (explicitModality || '').trim().toUpperCase();
  if (exp) return exp;
  const lower = (examName || '').toLowerCase();
  if (/\bmri\b|\bmrcp\b|\bmra\b/.test(lower)) return 'MR';
  if (/\bultrasound\b|\bsonogram\b|\bus\b/.test(lower)) return 'US';
  if (/\bmammogram\b|\bmammography\b/.test(lower)) return 'MG';
  if (/\bpet\b/.test(lower)) return 'PT';
  if (/\bx-?ray\b|\bradiograph\b/.test(lower)) return 'CR';
  return fallback;
}

function getField<T = unknown>(
  obj: Record<string, unknown> | undefined | null,
  key: string
): T | undefined {
  if (!obj) return undefined;
  return obj[key] as T | undefined;
}

export interface ExtractAndStoreResult {
  ok: boolean;
  offline: boolean;
  timedOut?: boolean;
  action?: string;
  case?: FollowUpCase | null;
  linked_case_id?: string | null;
  payload?: Record<string, unknown>;
  error?: string;
}

export async function extractAndStoreFollowUp(
  db: Database.Database,
  reportId: string,
  actorUsername: string,
  signalOverrides?: FollowUpSignalOverrides | null
): Promise<ExtractAndStoreResult> {
  const context = await buildExtractionContext(db, reportId);
  if (!context) {
    return {
      ok: false,
      offline: false,
      error: `Report ${reportId} or associated order not found`,
    };
  }

  const url = getFollowUpAgentUrl();
  const requestBody = {
    report: {
      ...context.report,
      mrn: context.order.mrn,
    },
    order: {
      ...context.order,
      facility_code: context.encounter?.facility_code ?? null,
    },
    patient: context.patient,
    ai_draft: context.ai_draft,
    acquire_check: context.acquire_check,
    pacs_metadata: context.pacs_metadata,
    prior_studies: context.prior_studies,
    existing_cases: context.existing_cases,
    ...(signalOverrides ? { signal_overrides: signalOverrides } : {}),
  };

  try {
    const res = await fetch(`${url}/api/v1/follow-ups/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(45000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        error: extractUpstreamError(res.status, text),
      };
    }

    const raw = (await res.json()) as Record<string, unknown>;
    const extraction =
      (raw.extraction as Record<string, unknown> | undefined) || raw;
    const confidence =
      (raw.confidence as Record<string, unknown> | undefined) || raw;

    const creationAction = String(
      raw.case_creation_action ||
        extraction.case_creation_action ||
        'CREATE_CASE'
    ).toUpperCase();

    if (creationAction === 'DO_NOT_CREATE_CASE') {
      writeAuditLog(db, {
        event_type: 'IFFA_NO_CASE_NEEDED',
        actor_username: actorUsername,
        record_id: context.order.record_id,
        accession_number: context.order.accession_number,
        study_instance_uid: context.order.study_instance_uid,
        details: `IFFA extracted report ${reportId}: DO_NOT_CREATE_CASE (no actionable follow-up recommendation / negation detected)`,
      });
      return {
        ok: true,
        offline: false,
        action: 'DO_NOT_CREATE_CASE',
        case: null,
        payload: raw,
      };
    }

    if (creationAction === 'LINK_TO_EXISTING_CASE') {
      const linkedCaseId = String(
        raw.linked_case_id || extraction.linked_case_id || ''
      ).trim();
      const existingCase = linkedCaseId
        ? getFollowUpCaseById(db, linkedCaseId)
        : null;
      if (existingCase) {
        const ts = nowIso();
        const existingPayload = existingCase.payload ?? { audit_trace: [] };
        const trace = Array.isArray(existingPayload.audit_trace)
          ? [...existingPayload.audit_trace]
          : [];
        trace.push({
          timestamp: ts,
          agent: 'recommendation_extraction',
          action: 'LINK_TO_EXISTING_CASE',
          details: `Report ${reportId} (${context.order.accession_number}) linked to existing case ${linkedCaseId}`,
        });
        db.prepare(
          `UPDATE follow_up_cases
           SET payload_json = ?, updated_at = ?
           WHERE case_id = ?`
        ).run(
          JSON.stringify({ ...existingPayload, audit_trace: trace }),
          ts,
          linkedCaseId
        );
        writeAuditLog(db, {
          event_type: 'IFFA_CASE_LINKED',
          actor_username: actorUsername,
          record_id: context.order.record_id,
          accession_number: context.order.accession_number,
          study_instance_uid: context.order.study_instance_uid,
          details: `Linked report ${reportId} to existing follow-up case ${linkedCaseId}`,
        });
        return {
          ok: true,
          offline: false,
          action: 'LINK_TO_EXISTING_CASE',
          linked_case_id: linkedCaseId,
          case: getFollowUpCaseById(db, linkedCaseId),
          payload: raw,
        };
      }
    }

    const ts = nowIso();
    const caseId = String(
      raw.case_id ||
        `IFFA-${new Date().getUTCFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`
    );
    const threadId = String(raw.thread_id || `iffa-thr-${caseId}`);

    const evidenceSpan = getField<Record<string, unknown>>(
      extraction,
      'evidence_span'
    );
    const sizeObj = getField<Record<string, unknown>>(extraction, 'size');
    const intervalObj = getField<Record<string, unknown>>(
      extraction,
      'interval'
    );
    const comparisonObj = getField<Record<string, unknown>>(
      extraction,
      'comparison'
    );

    const intervalVal =
      typeof intervalObj?.value === 'number' ? intervalObj.value : null;
    const intervalUnit =
      typeof intervalObj?.unit === 'string' ? intervalObj.unit : null;

    const confidenceBand = String(
      confidence.confidence_band || 'VERY_LOW'
    ).toUpperCase();
    const hardStops = Array.isArray(confidence.hard_stops_triggered)
      ? confidence.hard_stops_triggered
      : [];
    const penalties = Array.isArray(confidence.penalties_applied)
      ? confidence.penalties_applied
      : [];
    const componentScores =
      (confidence.component_scores as Record<string, unknown> | undefined) ||
      DEFAULT_COMPONENT_SCORES;
    const approvalEnabled =
      confidence.approval_enabled === true && hardStops.length === 0 ? 1 : 0;

    const humanReviewReasons = Array.isArray(extraction.human_review_reasons)
      ? extraction.human_review_reasons
      : [];
    const urgentFlag = extraction.urgent_flag ? 1 : 0;
    const needsHumanReview =
      extraction.needs_human_review || humanReviewReasons.length > 0 ? 1 : 0;

    const dueDate = addIntervalToDate(
      context.report.signed_date_time || ts,
      intervalVal,
      intervalUnit
    );

    const initialStatus: FollowUpStatus =
      confidenceBand === 'VERY_LOW' || hardStops.length > 0
        ? 'escalated'
        : 'open';

    const contactPref = context.patient?.mobile_phone ? 'SMS' : 'Portal';
    const refProvider =
      context.order.referring_provider_name ||
      context.order.ordering_provider_name ||
      null;

    // Check if this report already has an open/active case created previously
    const existingForReport = db
      .prepare(
        `SELECT case_id FROM follow_up_cases WHERE report_id = ? LIMIT 1`
      )
      .get(reportId) as { case_id: string } | undefined;

    const finalCaseId = existingForReport?.case_id || caseId;
    const finalThreadId = existingForReport
      ? (
          db
            .prepare('SELECT thread_id FROM follow_up_cases WHERE case_id = ?')
            .get(finalCaseId) as { thread_id: string }
        ).thread_id
      : threadId;

    const nextExam =
      typeof extraction.next_exam === 'string' ? extraction.next_exam : null;
    const nextExamModality = inferModalityFromExam(
      nextExam,
      typeof extraction.next_exam_modality === 'string'
        ? extraction.next_exam_modality
        : null,
      context.order.modality
    );

    const payloadJson = JSON.stringify({
      ...raw,
      baseline_signals: raw.signals,
      case_id: finalCaseId,
      thread_id: finalThreadId,
      audit_trace: Array.isArray(raw.audit_trace) ? raw.audit_trace : [],
    });

    if (existingForReport) {
      db.prepare(
        `UPDATE follow_up_cases
         SET row_version = row_version + 1,
             evidence_sentence = ?,
             evidence_start = ?,
             evidence_end = ?,
             finding = ?,
             location = ?,
             size_value = ?,
             size_unit = ?,
             next_exam = ?,
             next_exam_modality = ?,
             interval_value = ?,
             interval_unit = ?,
             recommended_action_text = ?,
             guideline = ?,
             urgent_flag = ?,
             needs_human_review = ?,
             human_review_reasons_json = ?,
             comparison_status = ?,
             prior_accession = ?,
             prior_size = ?,
             confidence_score = ?,
             confidence_band = ?,
             component_scores_json = ?,
             penalties_applied_json = ?,
             hard_stops_triggered_json = ?,
             recommended_workflow_action = ?,
             approval_enabled = ?,
             model_version_id = ?,
             ruleset_id = ?,
             ruleset_version = ?,
             evidence_ids_json = ?,
             calculation_timestamp = ?,
             correlation_id = ?,
             case_priority = ?,
             ui_color = ?,
             suggested_outcome = ?,
             due_date = ?,
             payload_json = ?,
             updated_at = ?
         WHERE case_id = ?`
      ).run(
        (evidenceSpan?.text as string) ?? null,
        typeof evidenceSpan?.start === 'number' ? evidenceSpan.start : null,
        typeof evidenceSpan?.end === 'number' ? evidenceSpan.end : null,
        String(extraction.finding || 'Incidental finding requiring follow-up'),
        typeof extraction.location === 'string' ? extraction.location : null,
        typeof sizeObj?.value === 'number' ? sizeObj.value : null,
        typeof sizeObj?.unit === 'string' ? sizeObj.unit : null,
        nextExam,
        nextExamModality,
        intervalVal,
        intervalUnit,
        typeof extraction.action === 'string' ? extraction.action : null,
        typeof extraction.guideline === 'string' ? extraction.guideline : null,
        urgentFlag,
        needsHumanReview,
        JSON.stringify(humanReviewReasons),
        typeof comparisonObj?.status === 'string' ? comparisonObj.status : null,
        typeof comparisonObj?.prior_accession === 'string'
          ? comparisonObj.prior_accession
          : null,
        comparisonObj?.prior_size !== undefined &&
          comparisonObj?.prior_size !== null
          ? String(comparisonObj.prior_size)
          : null,
        Number(confidence.confidence_score ?? 0),
        confidenceBand,
        JSON.stringify(componentScores),
        JSON.stringify(penalties),
        JSON.stringify(hardStops),
        String(confidence.recommended_action || 'ESCALATE'),
        approvalEnabled,
        typeof confidence.model_version_id === 'string'
          ? confidence.model_version_id
          : 'gpt-5',
        typeof confidence.ruleset_id === 'string'
          ? confidence.ruleset_id
          : 'IFU-CONFIDENCE-POC-001',
        typeof confidence.ruleset_version === 'string'
          ? confidence.ruleset_version
          : '1.0.0',
        JSON.stringify(
          Array.isArray(confidence.evidence_ids)
            ? confidence.evidence_ids
            : [reportId]
        ),
        typeof confidence.calculation_timestamp === 'string'
          ? confidence.calculation_timestamp
          : ts,
        typeof confidence.correlation_id === 'string'
          ? confidence.correlation_id
          : `corr-${finalCaseId}`,
        typeof confidence.case_priority === 'string'
          ? confidence.case_priority
          : 'STANDARD_REVIEW',
        typeof confidence.ui_color === 'string' ? confidence.ui_color : 'RED',
        typeof extraction.suggested_outcome === 'string'
          ? extraction.suggested_outcome
          : 'Plan next visit',
        dueDate,
        payloadJson,
        ts,
        finalCaseId
      );
    } else {
      db.prepare(
        `INSERT INTO follow_up_cases (
           case_id, thread_id, row_version, record_id, report_id, accession_number, mrn,
           study_instance_uid, evidence_sentence, evidence_start, evidence_end,
           finding, location, size_value, size_unit, next_exam, next_exam_modality,
           interval_value, interval_unit, recommended_action_text, guideline,
           urgent_flag, needs_human_review, human_review_reasons_json,
           comparison_status, prior_accession, prior_size,
           confidence_score, confidence_band, component_scores_json,
           penalties_applied_json, hard_stops_triggered_json,
           recommended_workflow_action, approval_enabled,
           model_version_id, ruleset_id, ruleset_version, evidence_ids_json,
           calculation_timestamp, correlation_id, case_priority, ui_color,
           suggested_outcome, contact_preference, status, owner_role, owner_name,
           referring_provider, due_date, payload_json, created_at, updated_at
         ) VALUES (
           ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         )`
      ).run(
        finalCaseId,
        finalThreadId,
        context.order.record_id,
        context.report.report_id,
        context.order.accession_number,
        context.order.mrn,
        context.order.study_instance_uid,
        (evidenceSpan?.text as string) ?? null,
        typeof evidenceSpan?.start === 'number' ? evidenceSpan.start : null,
        typeof evidenceSpan?.end === 'number' ? evidenceSpan.end : null,
        String(extraction.finding || 'Incidental finding requiring follow-up'),
        typeof extraction.location === 'string' ? extraction.location : null,
        typeof sizeObj?.value === 'number' ? sizeObj.value : null,
        typeof sizeObj?.unit === 'string' ? sizeObj.unit : null,
        nextExam,
        nextExamModality,
        intervalVal,
        intervalUnit,
        typeof extraction.action === 'string' ? extraction.action : null,
        typeof extraction.guideline === 'string' ? extraction.guideline : null,
        urgentFlag,
        needsHumanReview,
        JSON.stringify(humanReviewReasons),
        typeof comparisonObj?.status === 'string' ? comparisonObj.status : null,
        typeof comparisonObj?.prior_accession === 'string'
          ? comparisonObj.prior_accession
          : null,
        comparisonObj?.prior_size !== undefined &&
          comparisonObj?.prior_size !== null
          ? String(comparisonObj.prior_size)
          : null,
        Number(confidence.confidence_score ?? 0),
        confidenceBand,
        JSON.stringify(componentScores),
        JSON.stringify(penalties),
        JSON.stringify(hardStops),
        String(confidence.recommended_action || 'ESCALATE'),
        approvalEnabled,
        typeof confidence.model_version_id === 'string'
          ? confidence.model_version_id
          : 'gpt-5',
        typeof confidence.ruleset_id === 'string'
          ? confidence.ruleset_id
          : 'IFU-CONFIDENCE-POC-001',
        typeof confidence.ruleset_version === 'string'
          ? confidence.ruleset_version
          : '1.0.0',
        JSON.stringify(
          Array.isArray(confidence.evidence_ids)
            ? confidence.evidence_ids
            : [reportId]
        ),
        typeof confidence.calculation_timestamp === 'string'
          ? confidence.calculation_timestamp
          : ts,
        typeof confidence.correlation_id === 'string'
          ? confidence.correlation_id
          : `corr-${finalCaseId}`,
        typeof confidence.case_priority === 'string'
          ? confidence.case_priority
          : 'STANDARD_REVIEW',
        typeof confidence.ui_color === 'string' ? confidence.ui_color : 'RED',
        typeof extraction.suggested_outcome === 'string'
          ? extraction.suggested_outcome
          : 'Plan next visit',
        contactPref,
        initialStatus,
        initialStatus === 'escalated' ? 'RADIOLOGIST' : 'SCHEDULING_COORDINATOR',
        initialStatus === 'escalated' ? 'Dr. Elena Rostova' : 'Follow-up Coordinator',
        refProvider,
        dueDate,
        payloadJson,
        ts,
        ts
      );
    }

    writeAuditLog(db, {
      event_type: 'IFFA_CASE_EXTRACTED',
      actor_username: actorUsername,
      record_id: context.order.record_id,
      accession_number: context.order.accession_number,
      study_instance_uid: context.order.study_instance_uid,
      details: `IFFA ${existingForReport ? 'updated' : 'created'} case ${finalCaseId} (score=${confidence.confidence_score}, band=${confidenceBand}, action=${confidence.recommended_action})`,
    });

    return {
      ok: true,
      offline: false,
      action: creationAction,
      case: getFollowUpCaseById(db, finalCaseId),
      payload: raw,
    };
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        ok: false,
        offline: false,
        timedOut: true,
        error:
          'Follow-Up & Close Agent timed out during recommendation extraction (45s).',
      };
    }
    return {
      ok: false,
      offline: true,
      timedOut: false,
      error:
        err instanceof Error
          ? err.message
          : 'Follow-Up & Close Agent (:8092) unreachable',
    };
  }
}

export async function scoreViaAgent(
  signals: FollowUpSignalOverrides,
  options?: {
    model_version_id?: string;
    evidence_ids?: string[];
    correlation_id?: string;
  }
): Promise<{
  ok: boolean;
  offline: boolean;
  data?: Record<string, unknown>;
  error?: string;
}> {
  const url = getFollowUpAgentUrl();
  try {
    const res = await fetch(`${url}/api/v1/follow-ups/score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        signals,
        model_version_id: options?.model_version_id || 'gpt-5',
        evidence_ids: options?.evidence_ids || [],
        correlation_id: options?.correlation_id,
      }),
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        error: extractUpstreamError(res.status, text),
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: true, offline: false, data };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error:
        err instanceof Error
          ? err.message
          : 'Follow-Up & Close Agent (:8092) unreachable',
    };
  }
}

export async function sendDecisionToAgent(
  threadId: string,
  body: Record<string, unknown>
): Promise<{
  ok: boolean;
  offline: boolean;
  statusCode?: number;
  data?: Record<string, unknown>;
  error?: string;
}> {
  const url = getFollowUpAgentUrl();
  try {
    const res = await fetch(
      `${url}/api/v1/follow-ups/${encodeURIComponent(threadId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
        cache: 'no-store',
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        statusCode: res.status,
        error: extractUpstreamError(res.status, text),
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: true, offline: false, statusCode: res.status, data };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error:
        err instanceof Error
          ? err.message
          : 'Follow-Up & Close Agent (:8092) unreachable',
    };
  }
}

export async function evaluateOverdueViaAgent(
  cases: Array<Record<string, unknown>>,
  asOfDate?: string
): Promise<{
  ok: boolean;
  offline: boolean;
  data?: Record<string, unknown>;
  error?: string;
}> {
  const url = getFollowUpAgentUrl();
  try {
    const res = await fetch(`${url}/api/v1/overdue/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cases,
        ...(asOfDate ? { as_of_date: asOfDate } : {}),
      }),
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        offline: false,
        error: extractUpstreamError(res.status, text),
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: true, offline: false, data };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error:
        err instanceof Error
          ? err.message
          : 'Follow-Up & Close Agent (:8092) unreachable',
    };
  }
}

export interface PlanNextVisitHandoffResult {
  follow_up_order_id: string;
  follow_up_accession_number: string;
  follow_up_schedule_thread_id: string | null;
  proposal_id: number | null;
  proposed_date: string | null;
  proposed_time: string | null;
  proposed_room: string | null;
  proposed_ae_title: string | null;
  proposed_floor: string | null;
  confidence_score: number | null;
  rationale: string | null;
  project4_offline: boolean;
  project4_timed_out: boolean;
  project4_error: string | null;
  proposal_saved: boolean;
}

export async function executePlanNextVisitHandoff(
  db: Database.Database,
  caseRow: FollowUpCase,
  actorUsername: string
): Promise<PlanNextVisitHandoffResult> {
  const ts = nowIso();
  const sourceOrder = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
    .get(caseRow.record_id) as RadiologyOrder | undefined;
  const patient = db
    .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
    .get(caseRow.mrn) as Patient | undefined;

  let existingOrder: RadiologyOrder | undefined;
  if (caseRow.follow_up_order_id) {
    existingOrder = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(caseRow.follow_up_order_id) as RadiologyOrder | undefined;

    if (existingOrder) {
      const activeProposal = db
        .prepare(
          `SELECT * FROM ai_schedule_proposals
           WHERE (record_id = ? OR thread_id = ?)
             AND status IN ('PENDING_CONFIRMATION', 'CONFIRMED')
           ORDER BY id DESC LIMIT 1`
        )
        .get(
          existingOrder.record_id,
          caseRow.follow_up_schedule_thread_id || ''
        ) as RawAiProposalRow | undefined;

      if (activeProposal) {
        return {
          follow_up_order_id: existingOrder.record_id,
          follow_up_accession_number: existingOrder.accession_number,
          follow_up_schedule_thread_id: activeProposal.thread_id,
          proposal_id: activeProposal.id,
          proposed_date: activeProposal.proposed_date,
          proposed_time: activeProposal.proposed_time,
          proposed_room: activeProposal.proposed_room,
          proposed_ae_title: activeProposal.proposed_ae_title,
          proposed_floor: activeProposal.proposed_floor,
          confidence_score: activeProposal.confidence_score,
          rationale: activeProposal.rationale,
          project4_offline: false,
          project4_timed_out: false,
          project4_error: null,
          proposal_saved: true,
        };
      }
    }
  }

  let encounter = existingOrder
    ? (db
        .prepare('SELECT * FROM encounters WHERE encounter_id = ? LIMIT 1')
        .get(existingOrder.encounter_id) as Encounter | undefined)
    : sourceOrder
      ? (db
          .prepare('SELECT * FROM encounters WHERE encounter_id = ? LIMIT 1')
          .get(sourceOrder.encounter_id) as Encounter | undefined)
      : (db
          .prepare(
            'SELECT * FROM encounters WHERE mrn = ? ORDER BY encounter_start DESC LIMIT 1'
          )
          .get(caseRow.mrn) as Encounter | undefined);

  const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const intervalMonths = intervalToMonths(
    caseRow.interval_value,
    caseRow.interval_unit
  );
  const dueDate =
    caseRow.due_date ||
    addIntervalToDate(
      caseRow.signed_date_time || ts,
      caseRow.interval_value,
      caseRow.interval_unit
    );

  let createdOrder: RadiologyOrder;
  let modality: string;
  let procDesc: string;
  let contrastPlanned: string;
  let priority: string;

  if (existingOrder) {
    createdOrder = existingOrder;
    modality = existingOrder.modality;
    procDesc = existingOrder.requested_procedure_description;
    contrastPlanned = existingOrder.contrast_planned || 'N';
    priority = existingOrder.priority || (caseRow.urgent_flag ? 'Urgent' : 'Routine');
  } else {
    const recordId = `REC-IFFA-${suffix}`;
    const accessionNumber = `ACC-IFFA-${suffix}`;

    let encounterId = encounter?.encounter_id;
    if (!encounterId) {
      encounterId = `ENC-IFFA-${suffix}`;
      db.prepare(
        `INSERT INTO encounters (
           encounter_id, mrn, encounter_assigning_authority, patient_class,
           encounter_status, facility_code, facility_name, current_location,
           attending_provider_id, attending_provider_name, encounter_start,
           payer_name, member_id, plan_name, authorization_status, authorization_number
         ) VALUES (?, ?, 'METRO_HOSP_VISIT', 'O', 'Arrived', 'FAC-DAL-01', 'Metro General Hospital', 'RAD-INTAKE', 'PRV-4410', 'Dr. Aris Thorne', ?, 'Standard', 'MEM-IFFA', 'Standard', 'Pending', NULL)`
      ).run(encounterId, caseRow.mrn, ts);
      encounter = db
        .prepare('SELECT * FROM encounters WHERE encounter_id = ? LIMIT 1')
        .get(encounterId) as Encounter | undefined;
    }

    modality = inferModalityFromExam(
      caseRow.next_exam,
      caseRow.next_exam_modality,
      sourceOrder?.modality || 'CT'
    );
    procDesc = caseRow.next_exam || `${modality} Follow-up (${caseRow.finding})`;
    contrastPlanned =
      /with\s+contrast|w\/\s*contrast|w\/\s*&\s*w\/o|multiphase|washout/i.test(
        procDesc
      ) && !/without\s+contrast|non-contrast/i.test(procDesc)
        ? 'Y'
        : 'N';
    const studyUid = `1.2.840.113619.2.55.3.604688119.868.${Math.floor(Date.now() / 1000)}.${Math.floor(Math.random() * 900 + 100)}`;
    priority = caseRow.urgent_flag ? 'Urgent' : 'Routine';
    const clinicalIndication = `IFFA Follow-up (${intervalMonths}m, due ${dueDate}) for ${caseRow.finding}${caseRow.location ? ` (${caseRow.location})` : ''} [Source Case: ${caseRow.case_id}]`;

    db.prepare(
      `INSERT INTO radiology_orders (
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
         ?, ?, ?, ?, ?, ?, ?, ?,
         ?, 'IFFA_ORCHESTRATOR', ?, ?, 'METRO_RIS', ?, ?, ?, ?,
         ?, ?, ?, ?, 'Ordered', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?,
         'SCHEDULED', ?, ?, ?, NULL, NULL, NULL, 'Scheduled',
         'IFFA_FOLLOW_UP', ?, ?, 'PHI-RESTRICTED', 'NONE', 0, NULL
       )`
    ).run(
      recordId,
      caseRow.mrn,
      encounterId,
      sourceOrder?.allergy_status || 'NKDA',
      sourceOrder?.contrast_reaction_history || 'None',
      sourceOrder?.pregnancy_screening_status || 'Not Applicable',
      sourceOrder?.accessibility_needs || 'None',
      sourceOrder?.transport_mode || 'Ambulatory',
      `ORD-IFFA-${suffix}`,
      `FL-IFFA-${suffix}`,
      accessionNumber,
      `RP-IFFA-${suffix}`,
      sourceOrder?.requested_procedure_code || '71250',
      procDesc,
      modality,
      caseRow.location || sourceOrder?.body_site || 'Chest',
      sourceOrder?.laterality || 'Not Applicable',
      clinicalIndication,
      priority,
      ts,
      sourceOrder?.ordering_provider_id || 'PRV-4410',
      caseRow.referring_provider ||
        sourceOrder?.ordering_provider_name ||
        'Dr. Aris Thorne',
      sourceOrder?.referring_provider_id || 'PRV-4410',
      caseRow.referring_provider ||
        sourceOrder?.referring_provider_name ||
        'Dr. Aris Thorne',
      `SPS-IFFA-${suffix}`,
      contrastPlanned,
      `${modality}_FOLLOWUP`,
      studyUid,
      caseRow.correlation_id || `CORR-${recordId}`,
      ts
    );

    createdOrder = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder;

    writeAuditLog(db, {
      event_type: 'IFFA_FOLLOWUP_ORDER_CREATED',
      actor_username: actorUsername,
      record_id: recordId,
      accession_number: accessionNumber,
      study_instance_uid: studyUid,
      details: `Stage 5->1 hand-off from ${caseRow.case_id}: created follow-up ${modality} order ${recordId} (${accessionNumber}) for ${procDesc}, due ${dueDate}`,
    });
  }

  // Stage 5 -> Stage 1 Project 4 intake call (120s timeout matching order-access-client.ts)
  let scheduleThreadId: string | null = null;
  let savedProposalRow: RawAiProposalRow | null = null;
  let project4Offline = false;
  let project4TimedOut = false;
  let project4Error: string | null = null;

  const occupiedSlots = getOccupiedSlots(db);
  const recentOrders = getPatientRecentOrders(db, caseRow.mrn, createdOrder.record_id);

  try {
    const p4Url = getOrderAccessAgentUrl();
    const patientName = patient
      ? `${patient.legal_given_name} ${patient.legal_family_name}`.trim()
      : caseRow.patient_name || caseRow.mrn;
    const intakeReq = {
      source_case_id: caseRow.case_id,
      mrn: caseRow.mrn,
      patient_name: patientName,
      source_finding: caseRow.finding,
      recommended_exam: procDesc,
      modality,
      body_site: caseRow.location || sourceOrder?.body_site || 'Chest',
      contrast: contrastPlanned === 'Y',
      interval_months: intervalMonths,
      report_date: (caseRow.signed_date_time || ts).slice(0, 10),
      priority,
      dob: patient?.date_of_birth || null,
      sex: patient?.administrative_sex || null,
      referring_physician:
        caseRow.referring_provider ||
        sourceOrder?.referring_provider_name ||
        null,
      facility: encounter?.facility_name || encounter?.facility_code || null,
      occupied_slots: occupiedSlots,
      patient_recent_orders: recentOrders,
    };

    const p4Res = await fetch(`${p4Url}/api/v1/intake/iffa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(intakeReq),
      signal: AbortSignal.timeout(120000),
      cache: 'no-store',
    });

    if (p4Res.ok) {
      const p4Json = (await p4Res.json()) as AiScheduleProposalPayload;
      if (p4Json.thread_id && p4Json.proposed_slot) {
        p4Json.record_id = createdOrder.record_id;
        p4Json.accession_number = createdOrder.accession_number;
        savedProposalRow = saveAiProposal(db, createdOrder, p4Json);
        scheduleThreadId = savedProposalRow.thread_id;
      } else {
        project4Error = 'Project 4 /intake/iffa response lacked proposed_slot';
      }
    } else {
      const errText = await p4Res.text().catch(() => '');
      project4Error = `Project 4 /intake/iffa returned HTTP ${p4Res.status}${errText ? `: ${errText}` : ''}`;
    }
  } catch (err) {
    if (isTimeoutError(err)) {
      project4TimedOut = true;
      project4Error =
        'Order & Access Agent (:8090) timed out waiting for AI schedule proposal (120s).';
    } else {
      project4Offline = true;
      project4Error =
        err instanceof Error
          ? err.message
          : 'Order & Access Agent (:8090) unreachable';
    }
  }

  // Fallback to /api/v1/schedule/propose if /intake/iffa returned non-OK or lacked proposed_slot while reachable
  if (!savedProposalRow && !project4Offline && !project4TimedOut) {
    const fallbackRes = await proposeScheduleForOrder({
      order: buildProject4OrderPayload(createdOrder, patient, encounter),
      target_date: dueDate,
      occupied_slots: occupiedSlots,
      patient_recent_orders: recentOrders,
    });
    if (fallbackRes.ok && fallbackRes.proposal) {
      const prop = fallbackRes.proposal;
      prop.record_id = createdOrder.record_id;
      prop.accession_number = createdOrder.accession_number;
      savedProposalRow = saveAiProposal(db, createdOrder, prop);
      scheduleThreadId = savedProposalRow.thread_id;
      project4Error = null;
    } else {
      project4Offline = fallbackRes.offline;
      project4TimedOut = Boolean(fallbackRes.timedOut);
      project4Error = fallbackRes.error || project4Error;
    }
  }

  if (savedProposalRow) {
    writeAuditLog(db, {
      event_type: 'AI_SCHEDULE_PROPOSED',
      actor_username: actorUsername,
      record_id: createdOrder.record_id,
      accession_number: createdOrder.accession_number,
      study_instance_uid: createdOrder.study_instance_uid,
      details: `Stage 5->1 Project 4 proposal created (${savedProposalRow.proposed_date} ${savedProposalRow.proposed_time} ${savedProposalRow.proposed_room}, confidence=${savedProposalRow.confidence_score}%) for IFFA case ${caseRow.case_id}`,
    });
  }

  db.prepare(
    `UPDATE follow_up_cases
     SET follow_up_order_id = ?,
         follow_up_accession_number = ?,
         follow_up_schedule_thread_id = COALESCE(?, follow_up_schedule_thread_id),
         due_date = COALESCE(due_date, ?),
         status = 'scheduled',
         updated_at = ?
     WHERE case_id = ?`
  ).run(
    createdOrder.record_id,
    createdOrder.accession_number,
    scheduleThreadId,
    dueDate,
    nowIso(),
    caseRow.case_id
  );

  return {
    follow_up_order_id: createdOrder.record_id,
    follow_up_accession_number: createdOrder.accession_number,
    follow_up_schedule_thread_id:
      scheduleThreadId ?? caseRow.follow_up_schedule_thread_id ?? null,
    proposal_id: savedProposalRow?.id ?? null,
    proposed_date: savedProposalRow?.proposed_date ?? null,
    proposed_time: savedProposalRow?.proposed_time ?? null,
    proposed_room: savedProposalRow?.proposed_room ?? null,
    proposed_ae_title: savedProposalRow?.proposed_ae_title ?? null,
    proposed_floor: savedProposalRow?.proposed_floor ?? null,
    confidence_score: savedProposalRow?.confidence_score ?? null,
    rationale: savedProposalRow?.rationale ?? null,
    project4_offline: project4Offline,
    project4_timed_out: project4TimedOut,
    project4_error: project4Error,
    proposal_saved: Boolean(savedProposalRow),
  };
}

export function completeLinkedFollowUpIfApplicable(
  db: Database.Database,
  orderRecordId: string,
  reportId: string,
  actorUsername: string
): FollowUpCase[] {
  const linkedRows = db
    .prepare(
      `SELECT * FROM follow_up_cases
       WHERE follow_up_order_id = ?
         AND status NOT IN ('completed', 'closed')`
    )
    .all(orderRecordId) as RawFollowUpCaseRow[];

  if (linkedRows.length === 0) return [];

  const ts = nowIso();
  const completed: FollowUpCase[] = [];

  for (const row of linkedRows) {
    const payload = safeJsonParse<FollowUpAgentPayload>(row.payload_json, {
      audit_trace: [],
    });
    const trace: Array<string | AiScheduleAuditTraceEntry> = Array.isArray(
      payload.audit_trace
    )
      ? [...payload.audit_trace]
      : [];
    trace.push({
      timestamp: ts,
      agent: 'followup_coordinator',
      action: 'AUTO_COMPLETE',
      actor: actorUsername,
      details: `Follow-up exam ${orderRecordId} report ${reportId} signed Final -> case completed.`,
    });

    db.prepare(
      `UPDATE follow_up_cases
       SET status = 'completed',
           overdue = 0,
           days_overdue = 0,
           closure_reason = 'Follow-up exam completed and signed',
           closed_at = ?,
           row_version = row_version + 1,
           payload_json = ?,
           updated_at = ?
       WHERE case_id = ?`
    ).run(
      ts,
      JSON.stringify({ ...payload, audit_trace: trace }),
      ts,
      row.case_id
    );

    writeAuditLog(db, {
      event_type: 'IFFA_CASE_COMPLETED',
      actor_username: actorUsername,
      record_id: orderRecordId,
      accession_number: row.follow_up_accession_number || row.accession_number,
      details: `Auto-completed follow-up case ${row.case_id} after report ${reportId} for ${orderRecordId} was signed Final`,
    });

    const updated = getFollowUpCaseById(db, row.case_id);
    if (updated) completed.push(updated);
  }

  return completed;
}

export interface DecisionValidationResult {
  ok: true;
  action: FollowUpDecisionAction;
  reviewed_at: string;
}

export interface DecisionValidationError {
  ok: false;
  statusCode: number;
  error: string;
}

export function validateFollowUpDecisionLocal(params: {
  caseRow: FollowUpCase;
  action: string;
  actor: string;
  actorRole: string;
  expectedRowVersion?: number | null;
  decisionReason?: string | null;
  rejectionReasonCode?: string | null;
  escalationReasonCode?: string | null;
  targetReviewRole?: string | null;
  clinicalResolutionNote?: string | null;
}): DecisionValidationResult | DecisionValidationError {
  const normAction = (params.action || '').trim().toLowerCase() as FollowUpDecisionAction;
  const normRole = (params.actorRole || '').trim().toUpperCase();

  if (
    !['approve', 'reject', 'escalate', 'clinical_resolve'].includes(normAction)
  ) {
    return {
      ok: false,
      statusCode: 422,
      error: `Unsupported decision action '${params.action}'.`,
    };
  }

  if (
    params.expectedRowVersion !== undefined &&
    params.expectedRowVersion !== null &&
    Number(params.expectedRowVersion) !== Number(params.caseRow.row_version)
  ) {
    return {
      ok: false,
      statusCode: 409,
      error: `Row version mismatch: expected ${params.expectedRowVersion}, current ${params.caseRow.row_version}. Refresh case before deciding.`,
    };
  }

  if (!params.actor.trim()) {
    return {
      ok: false,
      statusCode: 422,
      error: 'Missing required field: reviewer_user_id (actor).',
    };
  }

  const hardStops = params.caseRow.hard_stops_triggered || [];
  const approvalEnabled = params.caseRow.approval_enabled === 1;
  const evidenceReviewed = params.caseRow.evidence_reviewed === 1;

  if (normAction === 'approve') {
    if (!approvalEnabled || hardStops.length > 0) {
      return {
        ok: false,
        statusCode: 403,
        error:
          'Approval blocked: confidence band or active hard-stop prevents administrative approval.',
      };
    }
    if (!evidenceReviewed) {
      return {
        ok: false,
        statusCode: 422,
        error:
          'Source evidence must be reviewed (evidence_reviewed == true) before approval.',
      };
    }
    if (!String(params.decisionReason || '').trim()) {
      return {
        ok: false,
        statusCode: 422,
        error: 'Missing required field: decision_reason.',
      };
    }
  } else if (normAction === 'reject') {
    if (!evidenceReviewed) {
      return {
        ok: false,
        statusCode: 422,
        error:
          'Source evidence must be reviewed (evidence_reviewed == true) before rejection.',
      };
    }
    if (!String(params.rejectionReasonCode || '').trim()) {
      return {
        ok: false,
        statusCode: 422,
        error: 'Missing required field: rejection_reason_code.',
      };
    }
  } else if (normAction === 'escalate') {
    if (!String(params.escalationReasonCode || '').trim()) {
      return {
        ok: false,
        statusCode: 422,
        error: 'Missing required field: escalation_reason_code.',
      };
    }
    if (!String(params.targetReviewRole || '').trim()) {
      return {
        ok: false,
        statusCode: 422,
        error: 'Missing required field: target_review_role.',
      };
    }
  } else if (normAction === 'clinical_resolve') {
    if (normRole !== 'RADIOLOGIST' && normRole !== 'DOCTOR') {
      return {
        ok: false,
        statusCode: 403,
        error: 'Clinical resolution requires RADIOLOGIST or DOCTOR role.',
      };
    }
    if (!evidenceReviewed) {
      return {
        ok: false,
        statusCode: 422,
        error:
          'Source evidence must be reviewed (evidence_reviewed == true) before clinical resolution.',
      };
    }
    if (
      !String(
        params.clinicalResolutionNote || params.decisionReason || ''
      ).trim()
    ) {
      return {
        ok: false,
        statusCode: 422,
        error:
          'Missing required clinical resolution / hard-stop reconciliation note.',
      };
    }
  }

  return {
    ok: true,
    action: normAction,
    reviewed_at: nowIso(),
  };
}

export function normalizeOutcome(
  raw: string | null | undefined,
  fallback: FollowUpOutcome = 'Plan next visit'
): FollowUpOutcome {
  const cleaned = (raw || '').trim();
  const valid: FollowUpOutcome[] = [
    'Plan next visit',
    'Return to radiology',
    'Escalate',
    'No further action',
  ];
  const match = valid.find((v) => v.toLowerCase() === cleaned.toLowerCase());
  return match ?? fallback;
}
