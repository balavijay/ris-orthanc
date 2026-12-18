export type UserRole =
  | 'ADMIN'
  | 'DOCTOR'
  | 'TECHNOLOGIST'
  | 'RADIOLOGIST'
  | 'SCHEDULING_COORDINATOR';

export type PacsTier = 'ACTIVE' | 'ARCHIVE' | 'NONE';

export type OrderStatus =
  | 'Ordered'
  | 'Scheduled'
  | 'Arrived'
  | 'In Progress'
  | 'Completed'
  | 'Cancelled';

export type ResultStatus = 'Final' | 'Preliminary' | 'Pending' | 'Scheduled' | 'Cancelled';

export type ReportStatus = 'Draft' | 'Preliminary' | 'Final';

export type PriorityLevel = 'STAT' | 'Urgent' | 'Routine';

export type SpsStatus = 'COMPLETED' | 'STARTED' | 'SCHEDULED' | 'DISCONTINUED';

export interface User {
  id: number;
  username: string;
  password_hash: string;
  full_name: string;
  role: UserRole;
  provider_or_tech_id: string | null;
  department: string | null;
  created_at: string;
}

export type PublicUser = Omit<User, 'password_hash'>;

export interface SessionUser {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  provider_or_tech_id: string | null;
  department: string | null;
}

export interface Patient {
  mrn: string;
  assigning_authority: string | null;
  identifier_type: string | null;
  legal_family_name: string;
  legal_given_name: string;
  date_of_birth: string | null;
  administrative_sex: string | null;
  patient_status: string | null;
  address_line1: string | null;
  city: string | null;
  state_region: string | null;
  postal_code: string | null;
  country: string | null;
  mobile_phone: string | null;
  email: string | null;
  preferred_language: string | null;
  interpreter_required: string | null;
  emergency_contact_name: string | null;
  emergency_contact_relationship: string | null;
  emergency_contact_phone: string | null;
}

export interface Encounter {
  encounter_id: string;
  mrn: string;
  encounter_assigning_authority: string | null;
  patient_class: string | null;
  encounter_status: string | null;
  facility_code: string | null;
  facility_name: string | null;
  current_location: string | null;
  attending_provider_id: string | null;
  attending_provider_name: string | null;
  encounter_start: string | null;
  payer_name: string | null;
  member_id: string | null;
  plan_name: string | null;
  authorization_status: string | null;
  authorization_number: string | null;
}

export interface RadiologyOrder {
  record_id: string;
  mrn: string;
  encounter_id: string;
  allergy_status: string | null;
  contrast_reaction_history: string | null;
  pregnancy_screening_status: string | null;
  accessibility_needs: string | null;
  transport_mode: string | null;
  placer_order_number: string | null;
  placer_assigning_authority: string | null;
  filler_order_number: string | null;
  accession_number: string;
  accession_issuer: string | null;
  requested_procedure_id: string | null;
  requested_procedure_code: string | null;
  requested_procedure_description: string;
  modality: string;
  body_site: string | null;
  laterality: string | null;
  clinical_indication: string | null;
  priority: PriorityLevel | string;
  order_status: OrderStatus | string;
  order_date_time: string | null;
  ordering_provider_id: string | null;
  ordering_provider_name: string | null;
  referring_provider_id: string | null;
  referring_provider_name: string | null;
  scheduled_date_time: string | null;
  scheduled_location: string | null;
  scheduled_station_ae_title: string | null;
  scheduled_procedure_step_id: string | null;
  sps_status: SpsStatus | string | null;
  contrast_planned: string | null;
  protocol_name: string | null;
  study_instance_uid: string | null;
  performed_start_date_time: string | null;
  performed_end_date_time: string | null;
  technologist_id: string | null;
  result_status: ResultStatus | string | null;
  source_system: string | null;
  correlation_id: string | null;
  last_updated_date_time: string | null;
  data_classification: string | null;
  pacs_tier: PacsTier;
  pacs_instance_count: number;
  pacs_last_synced_at: string | null;
  arrived_date_time: string | null;
  tech_images_acquired: number | null;
  tech_contrast_used: string | null;
  tech_dose_dlp: string | null;
  tech_notes: string | null;
}

export interface ViewerUrls {
  persistentViewerUrl: string | null;
  ohifViewerUrl: string | null;
  explorerUrl: string | null;
}

export interface RadiologyOrderWithContext extends RadiologyOrder {
  patient_name: string;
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
  report_status: ReportStatus | string | null;
  critical_finding_flag: number | null;
  signed_date_time: string | null;
  ai_draft?: AiDraft | null;
  acquire_check?: AcquireCheckRecord | null;
  follow_up_case?: FollowUpCase | null;
  viewer_urls: ViewerUrls;
}

export interface RadiologyReport {
  report_id: string;
  record_id: string;
  accession_number: string;
  radiologist_id: string | null;
  radiologist_name: string | null;
  clinical_history: string | null;
  technique: string | null;
  findings: string | null;
  impression: string | null;
  critical_finding_flag: number;
  report_status: ReportStatus | string;
  signed_date_time: string | null;
  ai_assisted: number;
  critical_acknowledged: number;
  critical_ack_by: string | null;
  critical_ack_at: string | null;
  distributed_channels: string | null;
  distributed_at: string | null;
}

export interface RadiologyReportWithContext extends RadiologyReport {
  mrn: string;
  patient_name: string;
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
  ai_draft?: AiDraft | null;
  acquire_check?: AcquireCheckRecord | null;
  follow_up_case?: FollowUpCase | null;
  viewer_urls: ViewerUrls;
}

export type AiSeverity = 'Critical' | 'High' | 'Moderate' | 'Low';

export interface AiFinding {
  text: string;
  conf: number;
  type: 'abnormal' | 'normal';
}

export interface AiDraft {
  id: number;
  record_id: string;
  accession_number: string;
  study_instance_uid: string | null;
  model: string;
  source: string;
  overall_confidence: number;
  severity: AiSeverity | string;
  severity_reason: string;
  critical_flag: number;
  findings_json: string;
  findings: AiFinding[];
  impression: string;
  summary: string;
  recommendation: string;
  used_in_report: number;
  generated_by: string | null;
  created_at: string;
}

export type Hl7MessageType = 'ADT^A04' | 'ORM^O01' | 'SIU^S12' | 'ORU^R01';

export interface Hl7Message {
  id: number;
  msg_type: Hl7MessageType | string;
  accession_number: string | null;
  mrn: string | null;
  ack_status: string;
  raw_message: string;
  actor_username: string | null;
  created_at: string;
}

export interface AppSettings {
  pacs_url_template: string;
  ai_endpoint_url: string;
  order_access_agent_url: string;
  acquire_check_agent_url: string;
  follow_up_close_agent_url: string;
}

export type FollowUpConfidenceBand = 'HIGH' | 'MEDIUM' | 'LOW' | 'VERY_LOW';

export type FollowUpUiColor = 'GREEN' | 'AMBER' | 'ORANGE' | 'RED';

export type FollowUpStatus =
  | 'open'
  | 'scheduled'
  | 'awaiting_radiology'
  | 'escalated'
  | 'completed'
  | 'closed';

export type FollowUpOutcome =
  | 'Plan next visit'
  | 'Return to radiology'
  | 'Escalate'
  | 'No further action';

export type FollowUpDecisionAction =
  | 'approve'
  | 'reject'
  | 'escalate'
  | 'clinical_resolve';

export interface FollowUpComponentScores {
  model_confidence: number;
  evidence_quality: number;
  image_quality: number;
  metadata_completeness: number;
  image_report_agreement: number;
  rule_applicability: number;
  identity_integrity: number;
}

export interface FollowUpPenalty {
  id: string;
  condition?: string;
  points: number;
  reason?: string;
}

export interface FollowUpHardStop {
  id: string;
  condition?: string;
  force_score_max: number;
  action: string;
  approval_enabled?: boolean;
  reason: string;
}

export interface FollowUpEscalationEvent {
  timestamp: string;
  level: number;
  tier_name: string;
  target_role: string;
  days_overdue: number;
  reason: string;
  reminder_sent?: boolean;
}

export interface FollowUpSignalOverrides {
  raw_probability?: number;
  no_key_image?: boolean;
  no_localization?: boolean;
  measurement_expected_but_missing?: boolean;
  finding_spans_multiple_series_without_consistent_localization?: boolean;
  source_instance_unavailable?: boolean;
  severe_motion_or_artifact?: boolean;
  moderate_motion_or_artifact?: boolean;
  incomplete_anatomic_coverage?: boolean;
  required_series_missing?: boolean;
  unsupported_reconstruction_or_series?: boolean;
  report_explicitly_conflicts_with_ai?: boolean;
  report_silent_on_finding?: boolean;
  finding_agrees_but_measurement_diff_within_tolerance?: boolean;
  finding_agrees_but_location_uncertain?: boolean;
  unsupported_finding_type?: boolean;
  supported_finding_with_minor_context_gap?: boolean;
  supported_finding_but_followup_rule_requires_missing_context?: boolean;
  finding_supported_but_no_followup_rule_matches?: boolean;
  identifier_mismatch_or_patient_conflict?: boolean;
  identity_provisional_no_conflict?: boolean;
  multiple_ai_findings_conflict?: boolean;
  ood_flag?: boolean;
  model_monitoring_status?: 'OK' | 'WARNING' | string;
  prior_study_contradiction?: boolean;
  model_version_status?: 'ACTIVE' | 'RETIRED' | 'UNAVAILABLE' | string;
  [key: string]: unknown;
}

export interface FollowUpAgentHealth {
  online: boolean;
  url: string;
  service?: string | null;
  port?: number | null;
  llm_mode?: 'openai' | 'rules_fallback' | 'rules' | string | null;
  llm_model?: string | null;
  openai_configured?: boolean;
  checkpointer?: string | null;
  ruleset_id?: string | null;
  ruleset_version?: string | null;
  pending_cases?: number | null;
  error: string | null;
}

export interface FollowUpAgentPayload {
  thread_id?: string | null;
  case_id?: string | null;
  case_creation_action?: 'CREATE_CASE' | 'LINK_TO_EXISTING_CASE' | 'DO_NOT_CREATE_CASE' | string;
  linked_case_id?: string | null;
  llm_mode?: string;
  llm_model?: string | null;
  extraction?: Record<string, unknown> | null;
  confidence?: Record<string, unknown> | null;
  decision_record?: Record<string, unknown> | null;
  coordinator_actions?: Record<string, unknown> | null;
  audit_trace: Array<string | AiScheduleAuditTraceEntry>;
  [key: string]: unknown;
}

export interface FollowUpScheduleSummary {
  proposal_id: number | null;
  thread_id: string | null;
  status: string | null;
  proposed_date: string | null;
  proposed_time: string | null;
  proposed_room: string | null;
  proposed_ae_title: string | null;
  proposed_floor: string | null;
  confidence_score: number | null;
  rationale: string | null;
  order_status: string | null;
  scheduled_date_time: string | null;
  scheduled_location: string | null;
}

export interface FollowUpCase {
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
  human_review_reasons: string[];
  comparison_status: string | null;
  prior_accession: string | null;
  prior_size: string | null;
  confidence_score: number;
  confidence_band: FollowUpConfidenceBand | string;
  component_scores_json: string;
  component_scores: FollowUpComponentScores;
  penalties_applied_json: string;
  penalties_applied: FollowUpPenalty[];
  hard_stops_triggered_json: string;
  hard_stops_triggered: FollowUpHardStop[];
  recommended_workflow_action: string;
  approval_enabled: number;
  model_version_id: string | null;
  ruleset_id: string | null;
  ruleset_version: string | null;
  evidence_ids_json: string | null;
  evidence_ids: string[];
  calculation_timestamp: string | null;
  correlation_id: string | null;
  case_priority: string | null;
  ui_color: FollowUpUiColor | string | null;
  suggested_outcome: FollowUpOutcome | string | null;
  final_outcome: FollowUpOutcome | string | null;
  decision_action: FollowUpDecisionAction | string | null;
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
  follow_up_schedule?: FollowUpScheduleSummary | null;
  addendum_requested: number;
  addendum_request_note: string | null;
  reminders_sent: number;
  contact_preference: string | null;
  status: FollowUpStatus;
  owner_role: string | null;
  owner_name: string | null;
  referring_provider: string | null;
  due_date: string | null;
  overdue: number;
  days_overdue: number;
  escalation_level: number;
  escalation_history_json: string | null;
  escalation_history: FollowUpEscalationEvent[];
  closure_reason: string | null;
  closed_at: string | null;
  review_duration_ms: number | null;
  payload_json: string;
  payload?: FollowUpAgentPayload | null;
  created_at: string;
  updated_at: string;
  patient_name?: string;
  date_of_birth?: string | null;
  administrative_sex?: string | null;
  modality?: string;
  requested_procedure_description?: string;
  signed_date_time?: string | null;
  radiologist_name?: string | null;
  report_status?: string | null;
  viewer_urls?: ViewerUrls;
}

export interface FollowUpKpis {
  total_cases: number;
  open_pending_review: number;
  scheduled_count: number;
  awaiting_radiology_count: number;
  escalated_count: number;
  completed_count: number;
  closed_count: number;
  band_counts: {
    HIGH: number;
    MEDIUM: number;
    LOW: number;
    VERY_LOW: number;
  };
  hard_stop_count: number;
  blocked_approval_count: number;
  overdue_count: number;
  on_time_rate_pct: number;
  override_rate_pct: number;
  avg_review_duration_ms: number | null;
}

export interface FollowUpListResponse {
  cases: FollowUpCase[];
  health: FollowUpAgentHealth;
  kpis: FollowUpKpis;
}

export interface AcquireCheckAgentHealth {
  online: boolean;
  url: string;
  service?: string | null;
  port?: number | null;
  llm_mode?: 'openai' | 'rules_fallback' | 'rules' | string | null;
  llm_model?: string | null;
  openai_configured?: boolean;
  checkpointer?: string | null;
  pending_signoffs?: number | null;
  protocol_count?: number | null;
  drl_count?: number | null;
  error: string | null;
}

export interface ProtocolSupportResult {
  recommended_protocol_id: string;
  recommended_protocol_name: string;
  alternative_protocol_id?: string | null;
  alternative_protocol_name?: string | null;
  reason: string;
  patient_adjustments: string[];
  scanner_compatible: boolean;
  scanner_note?: string;
  radiologist_approval_required: boolean;
  approval_status: 'not_required' | 'pending' | 'approved' | 'rejected' | string;
  approved_by?: string | null;
  approved_at?: string | null;
  expected_series_count?: number;
  expected_min_images?: number;
  contrast_required?: boolean;
}

export interface AcquisitionQcResult {
  result: 'PASS' | 'WARN' | 'FAIL' | string;
  expected_series_count: number;
  actual_series_count: number;
  expected_min_images: number;
  actual_images: number;
  completeness_ok: boolean;
  header_consistency_ok: boolean;
  issues: string[];
  repeat_requested: boolean;
  repeat_reason?: string | null;
  scanner_fault_suspected: boolean;
  qc_notes_for_reader: string;
  protocol_used?: string | null;
}

export interface DoseStewardshipResult {
  modality: string;
  ionizing: boolean;
  ctdivol_mgy?: number | null;
  dlp_mgycm?: number | null;
  dap_gycm2?: number | null;
  drl_ctdivol_mgy?: number | null;
  drl_dlp_mgycm?: number | null;
  drl_dap_gycm2?: number | null;
  percent_of_drl?: number | null;
  cumulative_dlp_mgycm?: number | null;
  contrast_used: boolean;
  contrast_status: string;
  alert: boolean;
  alert_reasons: string[];
  alert_reason?: string | null;
  review_required: boolean;
  summary: string;
}

export interface AcquireStage3Handoff {
  ready_for_reading: boolean;
  protocol_used?: string | null;
  protocol_name?: string | null;
  series_count?: number | null;
  images_acquired?: number | null;
  qc_result?: string | null;
  qc_notes?: string | null;
  dose_alert?: boolean;
  hold_reason?: string | null;
  [key: string]: unknown;
}

export interface AcquireStage6Handoff {
  scanner_fault_suspected: boolean;
  station_ae?: string | null;
  station_ae_title?: string | null;
  fault_details?: string | null;
  repeated_artifacts?: boolean;
  modality?: string | null;
  reason?: string | null;
  recommended_action?: string | null;
  [key: string]: unknown;
}

export interface AcquireHandoffs {
  stage3_reading?: AcquireStage3Handoff | null;
  stage6_equipment?: AcquireStage6Handoff | null;
}

export type AcquireCheckStatus =
  | 'PROTOCOL_ONLY'
  | 'PENDING_SIGNOFF'
  | 'SIGNED_OFF'
  | 'REPEAT_REQUESTED'
  | 'ESCALATED';

export interface AcquireCheckPayload {
  thread_id?: string | null;
  record_id: string;
  accession_number: string;
  status: AcquireCheckStatus | string;
  llm_mode?: 'openai' | 'rules_fallback' | string;
  llm_model?: string | null;
  protocol_support: ProtocolSupportResult;
  acquisition_qc?: AcquisitionQcResult | null;
  dose_stewardship?: DoseStewardshipResult | null;
  handoffs?: AcquireHandoffs | null;
  ready_for_reading?: boolean;
  decision_record?: Record<string, unknown> | null;
  audit_trace: Array<string | AiScheduleAuditTraceEntry>;
}

export interface AcquireCheckRecord {
  id: number;
  record_id: string;
  accession_number: string;
  thread_id: string | null;
  status: AcquireCheckStatus;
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
  payload?: AcquireCheckPayload | null;
  signed_off_by: string | null;
  signed_off_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderAccessAgentHealth {
  online: boolean;
  url: string;
  service?: string | null;
  port?: number | null;
  llm_mode?: 'openai' | 'rules_fallback' | 'rules' | string | null;
  llm_model?: string | null;
  openai_configured?: boolean;
  checkpointer?: string | null;
  pending_proposals?: number | null;
  resource_count?: number | null;
  error: string | null;
}

export interface AiScheduleSlotOption {
  date: string;
  time: string;
  room: string;
  ae_title: string;
  floor: string;
  score: number;
  rationale: string;
}

export interface AiScheduleCompleteness {
  status: 'complete' | 'incomplete' | 'invalid' | string;
  acr_appropriateness_score: number;
  missing_items: string[];
  duplicate_warnings: string[];
  prior_auth_required: boolean;
  auth_status: string;
  referrer_query: string | null;
  summary: string;
}

export interface AiScheduleReminderItem {
  offset_hours?: number;
  timing?: string;
  channel: string;
  scheduled_for?: string;
  status: string;
  message?: string;
}

export interface AiSchedulePreparation {
  readiness_status: 'ready' | 'at_risk' | 'not_ready' | string;
  prep_instructions: string[];
  outstanding_items: string[];
  contrast_premed_required: boolean;
  escalation_required: boolean;
  reminder_schedule: AiScheduleReminderItem[];
}

export interface AiScheduleAuditTraceEntry {
  node?: string;
  agent?: string;
  timestamp?: string;
  action?: string;
  summary?: string;
  details?: string;
  [key: string]: unknown;
}

export interface AiScheduleProposalPayload {
  thread_id: string;
  record_id: string;
  accession_number: string;
  status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'REJECTED' | string;
  llm_mode?: string;
  llm_model?: string | null;
  completeness: AiScheduleCompleteness;
  proposed_slot: AiScheduleSlotOption;
  alternative_slots: AiScheduleSlotOption[];
  preparation: AiSchedulePreparation;
  audit_trace: Array<string | AiScheduleAuditTraceEntry>;
}

export type AiScheduleProposalStatus =
  | 'PENDING_CONFIRMATION'
  | 'CONFIRMED'
  | 'REJECTED';

export interface AiScheduleProposal {
  id: number;
  record_id: string;
  accession_number: string;
  thread_id: string;
  status: AiScheduleProposalStatus;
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
  payload?: AiScheduleProposalPayload | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  order?: RadiologyOrderWithContext;
}

export interface ScheduleRoom {
  room: string;
  ae_title: string;
  modalities: string[];
}

export interface ScheduleResponse {
  date: string;
  unscheduled: RadiologyOrderWithContext[];
  dayOrders: RadiologyOrderWithContext[];
  rooms: ScheduleRoom[];
  allRooms: ScheduleRoom[];
  availableDates: Array<{ date: string; count: number }>;
  aiProposals: AiScheduleProposal[];
  agentHealth: OrderAccessAgentHealth;
}

export interface AuditLog {
  id: number;
  event_type: string;
  actor_username: string | null;
  record_id: string | null;
  accession_number: string | null;
  study_instance_uid: string | null;
  source_tier: string | null;
  target_tier: string | null;
  details: string | null;
  created_at: string;
}

export interface PacsServerHealth {
  tier: 'ACTIVE' | 'ARCHIVE';
  online: boolean;
  url: string;
  publicUrl: string;
  name: string | null;
  dicomAet: string | null;
  version: string | null;
  studyCount: number | null;
  instanceCount: number | null;
  storageCompression: boolean | null;
  error: string | null;
}

export interface PacsHealthResponse {
  active: PacsServerHealth;
  archive: PacsServerHealth;
  checkedAt: string;
}

export interface PacsStudyStatus {
  accession: string;
  record_id: string | null;
  study_instance_uid: string | null;
  ris_pacs_tier: PacsTier;
  ris_instance_count: number;
  active: {
    online: boolean;
    available: boolean;
    orthancStudyId: string | null;
    instanceCount: number;
    viewerUrls: ViewerUrls;
    error?: string | null;
  };
  archive: {
    online: boolean;
    available: boolean;
    orthancStudyId: string | null;
    instanceCount: number;
    viewerUrls: ViewerUrls;
    error?: string | null;
  };
}

export interface DashboardResponse {
  kpis: {
    totalOrders: number;
    pendingReads: number;
    statExams: number;
    contrastStudies: number;
    completedOrders: number;
    inProgressOrders: number;
    scheduledOrders: number;
    cancelledOrders: number;
    activePacsStudies: number;
    archivePacsStudies: number;
    criticalFindings: number;
    aiDraftsCount: number;
    criticalResultsCount: number;
    hl7TotalCount: number;
    hl7ErrorCount: number;
  };
  modalityBreakdown: Array<{ modality: string; count: number }>;
  facilityBreakdown: Array<{ facility_code: string; facility_name: string; count: number }>;
  statusBreakdown: Array<{ status: string; count: number }>;
  pacsHealth: PacsHealthResponse;
  recentAuditLogs: AuditLog[];
}

export interface PatientListItem extends Patient {
  row_id?: number;
  order_count: number;
  last_order_date: string | null;
  latest_allergy_status: string | null;
  case_status: string;
  accession_numbers?: string[];
}

export type PatientWithStats = PatientListItem;

export interface PatientDetailResponse {
  patient: Patient;
  encounters: Encounter[];
  orders: RadiologyOrderWithContext[];
  reports: RadiologyReport[];
}

export interface OrderDetailResponse {
  order: RadiologyOrderWithContext;
  patient: Patient;
  encounter: Encounter | null;
  report: RadiologyReport | null;
  audit_logs: AuditLog[];
  viewer_urls: ViewerUrls;
}
