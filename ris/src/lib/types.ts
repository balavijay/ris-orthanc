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
