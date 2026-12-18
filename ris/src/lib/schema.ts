import type Database from 'better-sqlite3';
import { nowIso } from './date-utils';
import { withFloorTag } from './room-floors';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'DOCTOR', 'TECHNOLOGIST', 'RADIOLOGIST', 'SCHEDULING_COORDINATOR')),
  provider_or_tech_id TEXT,
  department TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS patients (
  mrn TEXT PRIMARY KEY,
  assigning_authority TEXT,
  identifier_type TEXT,
  legal_family_name TEXT NOT NULL,
  legal_given_name TEXT NOT NULL,
  date_of_birth TEXT,
  administrative_sex TEXT,
  patient_status TEXT,
  address_line1 TEXT,
  city TEXT,
  state_region TEXT,
  postal_code TEXT,
  country TEXT,
  mobile_phone TEXT,
  email TEXT,
  preferred_language TEXT,
  interpreter_required TEXT,
  emergency_contact_name TEXT,
  emergency_contact_relationship TEXT,
  emergency_contact_phone TEXT
);

CREATE TABLE IF NOT EXISTS encounters (
  encounter_id TEXT PRIMARY KEY,
  mrn TEXT NOT NULL,
  encounter_assigning_authority TEXT,
  patient_class TEXT,
  encounter_status TEXT,
  facility_code TEXT,
  facility_name TEXT,
  current_location TEXT,
  attending_provider_id TEXT,
  attending_provider_name TEXT,
  encounter_start TEXT,
  payer_name TEXT,
  member_id TEXT,
  plan_name TEXT,
  authorization_status TEXT,
  authorization_number TEXT,
  FOREIGN KEY (mrn) REFERENCES patients(mrn) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS radiology_orders (
  record_id TEXT PRIMARY KEY,
  mrn TEXT NOT NULL,
  encounter_id TEXT NOT NULL,
  allergy_status TEXT,
  contrast_reaction_history TEXT,
  pregnancy_screening_status TEXT,
  accessibility_needs TEXT,
  transport_mode TEXT,
  placer_order_number TEXT,
  placer_assigning_authority TEXT,
  filler_order_number TEXT,
  accession_number TEXT UNIQUE NOT NULL,
  accession_issuer TEXT,
  requested_procedure_id TEXT,
  requested_procedure_code TEXT,
  requested_procedure_description TEXT NOT NULL,
  modality TEXT NOT NULL,
  body_site TEXT,
  laterality TEXT,
  clinical_indication TEXT,
  priority TEXT NOT NULL DEFAULT 'Routine',
  order_status TEXT NOT NULL DEFAULT 'Scheduled',
  order_date_time TEXT,
  ordering_provider_id TEXT,
  ordering_provider_name TEXT,
  referring_provider_id TEXT,
  referring_provider_name TEXT,
  scheduled_date_time TEXT,
  scheduled_location TEXT,
  scheduled_station_ae_title TEXT,
  scheduled_procedure_step_id TEXT,
  sps_status TEXT,
  contrast_planned TEXT,
  protocol_name TEXT,
  study_instance_uid TEXT,
  performed_start_date_time TEXT,
  performed_end_date_time TEXT,
  technologist_id TEXT,
  result_status TEXT,
  source_system TEXT,
  correlation_id TEXT,
  last_updated_date_time TEXT,
  data_classification TEXT,
  pacs_tier TEXT NOT NULL DEFAULT 'NONE' CHECK (pacs_tier IN ('ACTIVE', 'ARCHIVE', 'NONE')),
  pacs_instance_count INTEGER NOT NULL DEFAULT 0,
  pacs_last_synced_at TEXT,
  FOREIGN KEY (mrn) REFERENCES patients(mrn) ON DELETE CASCADE,
  FOREIGN KEY (encounter_id) REFERENCES encounters(encounter_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS radiology_reports (
  report_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  accession_number TEXT NOT NULL,
  radiologist_id TEXT,
  radiologist_name TEXT,
  clinical_history TEXT,
  technique TEXT,
  findings TEXT,
  impression TEXT,
  critical_finding_flag INTEGER NOT NULL DEFAULT 0,
  report_status TEXT NOT NULL DEFAULT 'Draft' CHECK (report_status IN ('Draft', 'Preliminary', 'Final')),
  signed_date_time TEXT,
  FOREIGN KEY (record_id) REFERENCES radiology_orders(record_id) ON DELETE CASCADE,
  FOREIGN KEY (accession_number) REFERENCES radiology_orders(accession_number) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  actor_username TEXT,
  record_id TEXT,
  accession_number TEXT,
  study_instance_uid TEXT,
  source_tier TEXT,
  target_tier TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT UNIQUE NOT NULL,
  accession_number TEXT NOT NULL,
  study_instance_uid TEXT,
  model TEXT NOT NULL,
  source TEXT NOT NULL,
  overall_confidence INTEGER NOT NULL,
  severity TEXT NOT NULL,
  severity_reason TEXT NOT NULL,
  critical_flag INTEGER NOT NULL DEFAULT 0,
  findings_json TEXT NOT NULL,
  impression TEXT NOT NULL,
  summary TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  used_in_report INTEGER NOT NULL DEFAULT 0,
  generated_by TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (record_id) REFERENCES radiology_orders(record_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS hl7_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_type TEXT NOT NULL,
  accession_number TEXT,
  mrn TEXT,
  ack_status TEXT NOT NULL,
  raw_message TEXT NOT NULL,
  actor_username TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_schedule_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL,
  accession_number TEXT NOT NULL,
  thread_id TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_CONFIRMATION' CHECK (status IN ('PENDING_CONFIRMATION','CONFIRMED','REJECTED')),
  proposed_date TEXT NOT NULL,
  proposed_time TEXT NOT NULL,
  proposed_room TEXT NOT NULL,
  proposed_ae_title TEXT NOT NULL,
  proposed_floor TEXT,
  completeness_status TEXT,
  readiness_status TEXT,
  confidence_score INTEGER NOT NULL DEFAULT 0,
  rationale TEXT,
  payload_json TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (record_id) REFERENCES radiology_orders(record_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS acquire_check_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT UNIQUE NOT NULL,
  accession_number TEXT NOT NULL,
  thread_id TEXT,
  status TEXT NOT NULL DEFAULT 'PROTOCOL_ONLY' CHECK (status IN ('PROTOCOL_ONLY','PENDING_SIGNOFF','SIGNED_OFF','REPEAT_REQUESTED','ESCALATED')),
  recommended_protocol_id TEXT,
  recommended_protocol_name TEXT,
  radiologist_approval_required INTEGER NOT NULL DEFAULT 0,
  protocol_approval_status TEXT,
  qc_result TEXT,
  repeat_requested INTEGER NOT NULL DEFAULT 0,
  dose_alert INTEGER NOT NULL DEFAULT 0,
  dlp_mgycm REAL,
  drl_dlp_mgycm REAL,
  percent_of_drl REAL,
  payload_json TEXT NOT NULL,
  signed_off_by TEXT,
  signed_off_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (record_id) REFERENCES radiology_orders(record_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS follow_up_cases (
  case_id TEXT PRIMARY KEY,
  thread_id TEXT UNIQUE NOT NULL,
  row_version INTEGER NOT NULL DEFAULT 1,
  record_id TEXT NOT NULL,
  report_id TEXT,
  accession_number TEXT NOT NULL,
  mrn TEXT NOT NULL,
  study_instance_uid TEXT,
  evidence_sentence TEXT,
  evidence_start INTEGER,
  evidence_end INTEGER,
  finding TEXT NOT NULL,
  location TEXT,
  size_value REAL,
  size_unit TEXT,
  next_exam TEXT,
  next_exam_modality TEXT,
  interval_value INTEGER,
  interval_unit TEXT,
  recommended_action_text TEXT,
  guideline TEXT,
  urgent_flag INTEGER NOT NULL DEFAULT 0,
  needs_human_review INTEGER NOT NULL DEFAULT 0,
  human_review_reasons_json TEXT,
  comparison_status TEXT,
  prior_accession TEXT,
  prior_size TEXT,
  confidence_score REAL NOT NULL DEFAULT 0,
  confidence_band TEXT NOT NULL DEFAULT 'VERY_LOW' CHECK (confidence_band IN ('HIGH','MEDIUM','LOW','VERY_LOW')),
  component_scores_json TEXT NOT NULL,
  penalties_applied_json TEXT NOT NULL,
  hard_stops_triggered_json TEXT NOT NULL,
  recommended_workflow_action TEXT NOT NULL DEFAULT 'ESCALATE',
  approval_enabled INTEGER NOT NULL DEFAULT 0,
  model_version_id TEXT,
  ruleset_id TEXT,
  ruleset_version TEXT,
  evidence_ids_json TEXT,
  calculation_timestamp TEXT,
  correlation_id TEXT,
  case_priority TEXT,
  ui_color TEXT,
  suggested_outcome TEXT,
  final_outcome TEXT,
  decision_action TEXT,
  evidence_reviewed INTEGER NOT NULL DEFAULT 0,
  evidence_reviewed_by TEXT,
  evidence_reviewed_at TEXT,
  decided_by TEXT,
  decided_role TEXT,
  decided_at TEXT,
  decision_reason TEXT,
  outcome_change_reason TEXT,
  rejection_reason_code TEXT,
  escalation_reason_code TEXT,
  target_review_role TEXT,
  follow_up_order_id TEXT,
  follow_up_accession_number TEXT,
  follow_up_schedule_thread_id TEXT,
  addendum_requested INTEGER NOT NULL DEFAULT 0,
  addendum_request_note TEXT,
  reminders_sent INTEGER NOT NULL DEFAULT 0,
  contact_preference TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','scheduled','awaiting_radiology','escalated','completed','closed')),
  owner_role TEXT,
  owner_name TEXT,
  referring_provider TEXT,
  due_date TEXT,
  overdue INTEGER NOT NULL DEFAULT 0,
  days_overdue INTEGER NOT NULL DEFAULT 0,
  escalation_level INTEGER NOT NULL DEFAULT 0,
  escalation_history_json TEXT,
  closure_reason TEXT,
  closed_at TEXT,
  review_duration_ms INTEGER,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (record_id) REFERENCES radiology_orders(record_id) ON DELETE CASCADE,
  FOREIGN KEY (mrn) REFERENCES patients(mrn) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_orders_mrn ON radiology_orders(mrn);
CREATE INDEX IF NOT EXISTS idx_orders_accession ON radiology_orders(accession_number);
CREATE INDEX IF NOT EXISTS idx_orders_modality ON radiology_orders(modality);
CREATE INDEX IF NOT EXISTS idx_orders_status ON radiology_orders(order_status);
CREATE INDEX IF NOT EXISTS idx_orders_scheduled ON radiology_orders(scheduled_date_time);
CREATE INDEX IF NOT EXISTS idx_orders_pacs_tier ON radiology_orders(pacs_tier);
CREATE INDEX IF NOT EXISTS idx_encounters_mrn ON encounters(mrn);
CREATE INDEX IF NOT EXISTS idx_reports_record ON radiology_reports(record_id);
CREATE INDEX IF NOT EXISTS idx_reports_accession ON radiology_reports(accession_number);
CREATE INDEX IF NOT EXISTS idx_ai_drafts_record ON ai_drafts(record_id);
CREATE INDEX IF NOT EXISTS idx_ai_drafts_study_uid ON ai_drafts(study_instance_uid);
CREATE INDEX IF NOT EXISTS idx_hl7_msg_type ON hl7_messages(msg_type);
CREATE INDEX IF NOT EXISTS idx_hl7_ack_status ON hl7_messages(ack_status);
CREATE INDEX IF NOT EXISTS idx_ai_sched_record_status ON ai_schedule_proposals(record_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_sched_date_status ON ai_schedule_proposals(proposed_date, status);
CREATE INDEX IF NOT EXISTS idx_acquire_check_status ON acquire_check_records(status);
CREATE INDEX IF NOT EXISTS idx_acquire_check_qc ON acquire_check_records(qc_result);
CREATE INDEX IF NOT EXISTS idx_followup_mrn ON follow_up_cases(mrn);
CREATE INDEX IF NOT EXISTS idx_followup_record ON follow_up_cases(record_id);
CREATE INDEX IF NOT EXISTS idx_followup_report ON follow_up_cases(report_id);
CREATE INDEX IF NOT EXISTS idx_followup_status ON follow_up_cases(status);
CREATE INDEX IF NOT EXISTS idx_followup_band ON follow_up_cases(confidence_band);
CREATE INDEX IF NOT EXISTS idx_followup_overdue ON follow_up_cases(overdue);
CREATE INDEX IF NOT EXISTS idx_followup_order_link ON follow_up_cases(follow_up_order_id);
`;

function ensureColumn(
  db: Database.Database,
  tableName: string,
  columnName: string,
  columnDef: string
): void {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name: string;
  }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

function ensureUsersRoleConstraint(db: Database.Database): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get() as { sql?: string } | undefined;
  if (!row?.sql || row.sql.includes('SCHEDULING_COORDINATOR')) {
    return;
  }

  db.transaction(() => {
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('ADMIN', 'DOCTOR', 'TECHNOLOGIST', 'RADIOLOGIST', 'SCHEDULING_COORDINATOR')),
        provider_or_tech_id TEXT,
        department TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO users_new (id, username, password_hash, full_name, role, provider_or_tech_id, department, created_at)
      SELECT id, username, password_hash, full_name, role, provider_or_tech_id, department, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
  })();
}

export function ensureSchema(db: Database.Database): void {
  db.exec(SCHEMA_SQL);
  ensureUsersRoleConstraint(db);

  // Safe, idempotent migrations for existing SQLite databases
  ensureColumn(db, 'radiology_orders', 'arrived_date_time', 'TEXT');
  ensureColumn(db, 'radiology_orders', 'tech_images_acquired', 'INTEGER');
  ensureColumn(db, 'radiology_orders', 'tech_contrast_used', 'TEXT');
  ensureColumn(db, 'radiology_orders', 'tech_dose_dlp', 'TEXT');
  ensureColumn(db, 'radiology_orders', 'tech_notes', 'TEXT');

  ensureColumn(
    db,
    'radiology_reports',
    'ai_assisted',
    'INTEGER NOT NULL DEFAULT 0'
  );
  ensureColumn(
    db,
    'radiology_reports',
    'critical_acknowledged',
    'INTEGER NOT NULL DEFAULT 0'
  );
  ensureColumn(db, 'radiology_reports', 'critical_ack_by', 'TEXT');
  ensureColumn(db, 'radiology_reports', 'critical_ack_at', 'TEXT');
  ensureColumn(db, 'radiology_reports', 'distributed_channels', 'TEXT');
  ensureColumn(db, 'radiology_reports', 'distributed_at', 'TEXT');

  // Idempotently append canonical floor tags to scheduled_location values missing a floor suffix
  const untaggedLocations = db
    .prepare(
      `SELECT record_id, scheduled_location
       FROM radiology_orders
       WHERE scheduled_location IS NOT NULL
         AND TRIM(scheduled_location) != ''
         AND lower(TRIM(scheduled_location)) NOT LIKE '%(ground floor)'
         AND lower(TRIM(scheduled_location)) NOT LIKE '%(1st floor)'
         AND lower(TRIM(scheduled_location)) NOT LIKE '%(2nd floor)'
         AND lower(TRIM(scheduled_location)) NOT LIKE '%(3rd floor)'`
    )
    .all() as Array<{ record_id: string; scheduled_location: string }>;

  if (untaggedLocations.length > 0) {
    const updateLocation = db.prepare(
      'UPDATE radiology_orders SET scheduled_location = ? WHERE record_id = ?'
    );
    db.transaction(() => {
      for (const row of untaggedLocations) {
        updateLocation.run(withFloorTag(row.scheduled_location), row.record_id);
      }
    })();
  }

  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_by, updated_at)
     VALUES ('order_access_agent_url', 'http://127.0.0.1:8090', 'system', ?)`
  ).run(nowIso());

  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_by, updated_at)
     VALUES ('acquire_check_agent_url', 'http://127.0.0.1:8091', 'system', ?)`
  ).run(nowIso());

  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_by, updated_at)
     VALUES ('follow_up_close_agent_url', 'http://127.0.0.1:8092', 'system', ?)`
  ).run(nowIso());
}
