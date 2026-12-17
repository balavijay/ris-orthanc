# System Architecture — RIS + Dual-Tier Orthanc PACS Federation + Order & Access Agent + Acquire & Check Agent

This repository implements an end-to-end **Radiology Information System (RIS)** federated with two **pure-Python Orthanc-compatible PACS servers** (`orthanc-active` hot clinical tier + `orthanc-archive` zlib-compressed cold archive tier), a **3-Agent LangGraph Order & Access Agent** (`order-access-agent` on `:8090`), and a **3-Agent Parallel LangGraph Acquire & Check Agent** (`acquire-check-agent` on `:8091`), running natively on Windows/Linux with **zero Docker dependency** and backed by synthetic clinical data from [radiology_orders_synthetic_data_2.xlsx](radiology_orders_synthetic_data_2.xlsx).

---

## 1. Five-Project Structure

| Project | Directory | Runtime & Stack | Role |
| :--- | :--- | :--- | :--- |
| **Project 1: RIS Portal** | [`ris/`](ris/) | Next.js 15 (App Router, TypeScript, Tailwind CSS) + SQLite (`better-sqlite3` WAL) on Node.js | Clinical worklists, 76-field order management, Scheduling & Arrival Desk (with purple AI scheduling confirmation), Modality Worklist (with purple AI Protocol Support, Acquisition QC & Dose Stewardship), HL7 v2.5 Monitor, PersistAI RadAssist reporting (with Stage 2→3 handoff pills), RBAC, audit logging, and PACS orchestration |
| **Project 2: Orthanc Active PACS** | [`orthanc-active/`](orthanc-active/) | Pure Python (`orthanc_server.py` with `pynetdicom` + `pydicom` + `sqlite3` + `ThreadingHTTPServer`) | Hot-tier uncompressed (`StorageCompression: false`) DICOM server (`C-ECHO`/`C-STORE`/`C-FIND` MWL), REST/DICOMweb, `STABLE_STUDY` webhooks, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer |
| **Project 3: Orthanc Archive PACS** | [`orthanc-archive/`](orthanc-archive/) | Pure Python (`orthanc_server.py` with `pynetdicom` + `pydicom` + `sqlite3` + `zlib` + `ThreadingHTTPServer`) | Cold-tier compressed (`StorageCompression: true`) long-term DICOM archive, Peer federation with Active, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer |
| **Project 4: Order & Access Agent** | [`order-access-agent/`](order-access-agent/) | Python 3.12 + FastAPI + LangGraph (`StateGraph`, `interrupt()`, `SqliteSaver`) + OpenAI (`ChatOpenAI` `gpt-5`) | Stage 1 3-agent orchestration (`referral_completeness` -> `scheduling_capacity` -> `patient_preparation` -> `human_approval`) on `:8090` with structured OpenAI reasoning, floor-aware capacity optimization, IFFA intake, and graceful `rules_fallback` |
| **Project 5: Acquire & Check Agent** | [`acquire-check-agent/`](acquire-check-agent/) | Python 3.12 + FastAPI + LangGraph (`StateGraph`, parallel fan-out, `interrupt()`, `SqliteSaver`) + OpenAI (`ChatOpenAI` `gpt-5`) | Stage 2 3-agent parallel orchestration (`protocol_support` -> `[acquisition_qc, dose_stewardship]` -> `human_signoff`) on `:8091` with protocol/DRL library, OpenAI structured reasoning, deterministic safety/dose guardrails, Stage 2→3/2→6 handoffs, and graceful `rules_fallback` |

Root orchestration scripts [`start-all.ps1`](start-all.ps1) and [`stop-all.ps1`](stop-all.ps1) manage all 5 local processes together while each project remains independently runnable in its own terminal.

---

## 2. Overall System Topology & Ports

```mermaid
flowchart TD
    Browser["Clinician Browser (Chrome / Edge)"]
    Modality["Hospital Modalities / Seeders (DAL_MR_02, DAL_CT_ED1, PLN_US_01)"]

    subgraph LocalHost["Local Host (127.0.0.1 — No Docker Required)"]
        RIS["RIS Portal (Next.js :3006)"]
        RISDB["RIS SQLite DB (ris/data/ris.db)"]
        RIS --> RISDB

        Agent["Order & Access Agent (FastAPI + LangGraph :8090)"]
        AgentDB["LangGraph SqliteSaver (order-access-agent/data/checkpoints.db)"]
        Agent --> AgentDB

        AcquireAgent["Acquire & Check Agent (FastAPI + LangGraph :8091)"]
        AcquireAgentDB["LangGraph SqliteSaver (acquire-check-agent/data/checkpoints.db)"]
        AcquireAgent --> AcquireAgentDB

        Active["Orthanc Active Server (HTTP :8042 / DICOM :4242 / AET: ORTHANC_ACTIVE)"]
        ActiveDB["Active SQLite + Uncompressed DCM (orthanc-active/orthanc-storage)"]
        MWLDir["Active MWL Folder (.wl files in orthanc-active/worklists)"]
        Active --> ActiveDB
        Active --> MWLDir

        Archive["Orthanc Archive Server (HTTP :8043 / DICOM :4243 / AET: ORTHANC_ARCHIVE)"]
        ArchiveDB["Archive SQLite + zlib DCM (orthanc-archive/orthanc-storage)"]
        Archive --> ArchiveDB
    end

    Browser -->|"HTTP + Cookie (ris_session)"| RIS
    Browser -->|"Cookie (orthanc_session via /login) / Explorer & PersistentVision (:8042)"| Active
    Browser -->|"Cookie (orthanc_session via /login) / Explorer & PersistentVision (:8043)"| Archive

    RIS -->|"REST JSON (propose / propose-batch / decision) -> :8090"| Agent
    RIS -->|"REST JSON (protocol/recommend / acquire/evaluate / decision) -> :8091"| AcquireAgent
    RIS -->|"REST + Basic Auth (ris_service) -> :8042"| Active
    RIS -->|"REST + Basic Auth (ris_service) -> :8043"| Archive
    Active -->|"POST /api/pacs/webhook & GET /api/ai/study-insight/{studyUid}"| RIS
    Archive -->|"POST /api/pacs/webhook & GET /api/ai/study-insight/{studyUid}"| RIS

    Modality -->|"C-FIND MWL (:4242) / C-STORE or STOW-RS"| Active
    Active <-->|"OrthancPeers REST (:8042 <-> :8043) & DICOM (:4242 <-> :4243)"| Archive
```

### Network & Port Allocation

| Component | Process | HTTP / Web Port | DICOM Port | DICOM AE Title | Storage / Persistence |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RIS Portal** | Next.js (`ris/`) | `3006` | N/A | N/A | SQLite WAL (`ris/data/ris.db`) |
| **Order & Access Agent** | Uvicorn (`order-access-agent/app/main.py`) | `8090` | N/A | N/A | LangGraph `SqliteSaver` (`order-access-agent/data/checkpoints.db`) |
| **Acquire & Check Agent** | Uvicorn (`acquire-check-agent/app/main.py`) | `8091` | N/A | N/A | LangGraph `SqliteSaver` (`acquire-check-agent/data/checkpoints.db`) |
| **Orthanc Active** | `orthanc-active/scripts/orthanc_server.py` | `8042` | `4242` | `ORTHANC_ACTIVE` | `StorageCompression: false` (raw `.dcm`) |
| **Orthanc Archive** | `orthanc-archive/scripts/orthanc_server.py` | `8043` | `4243` | `ORTHANC_ARCHIVE` | `StorageCompression: true` (`.dcm.zlib` level 6) |

---

## 3. RIS SQLite Relational Schema (`ris/data/ris.db`)

The RIS database uses SQLite in WAL mode (`PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`) defined in [`ris/src/lib/schema.ts`](ris/src/lib/schema.ts) and preserves all 76 fields from `radiology_orders_synthetic_data_2.xlsx` across normalized clinical tables plus PACS tracking and audit tables.

```mermaid
erDiagram
    patients ||--o{ encounters : "has encounters"
    patients ||--o{ radiology_orders : "has orders"
    encounters ||--o{ radiology_orders : "contextualizes"
    radiology_orders ||--o{ radiology_reports : "interpreted by"
    radiology_orders ||--o| ai_drafts : "assisted by"
    radiology_orders ||--o{ ai_schedule_proposals : "scheduled via"
    radiology_orders ||--o| acquire_check_records : "checked via"

    users {
        INTEGER id PK
        TEXT username UK
        TEXT password_hash
        TEXT full_name
        TEXT role
        TEXT provider_or_tech_id
        TEXT department
        TEXT created_at
    }

    patients {
        TEXT mrn PK
        TEXT assigning_authority
        TEXT identifier_type
        TEXT legal_family_name
        TEXT legal_given_name
        TEXT date_of_birth
        TEXT administrative_sex
        TEXT patient_status
        TEXT mobile_phone
        TEXT preferred_language
        TEXT interpreter_required
        TEXT emergency_contact_name
    }

    encounters {
        TEXT encounter_id PK
        TEXT mrn FK
        TEXT patient_class
        TEXT encounter_status
        TEXT facility_code
        TEXT facility_name
        TEXT current_location
        TEXT attending_provider_id
        TEXT encounter_start
        TEXT payer_name
        TEXT authorization_status
        TEXT authorization_number
    }

    radiology_orders {
        TEXT record_id PK
        TEXT mrn FK
        TEXT encounter_id FK
        TEXT accession_number UK
        TEXT requested_procedure_code
        TEXT requested_procedure_description
        TEXT modality
        TEXT body_site
        TEXT priority
        TEXT order_status
        TEXT scheduled_station_ae_title
        TEXT study_instance_uid
        TEXT result_status
        TEXT arrived_date_time
        INTEGER tech_images_acquired
        TEXT tech_contrast_used
        TEXT tech_dose_dlp
        TEXT tech_notes
        TEXT pacs_tier
        INTEGER pacs_instance_count
        TEXT pacs_last_synced_at
    }

    radiology_reports {
        TEXT report_id PK
        TEXT record_id FK
        TEXT accession_number FK
        TEXT radiologist_id
        TEXT radiologist_name
        TEXT clinical_history
        TEXT technique
        TEXT findings
        TEXT impression
        INTEGER critical_finding_flag
        TEXT report_status
        TEXT signed_date_time
        INTEGER ai_assisted
        INTEGER critical_acknowledged
        TEXT critical_ack_by
        TEXT critical_ack_at
        TEXT distributed_channels
        TEXT distributed_at
    }

    audit_logs {
        INTEGER id PK
        TEXT event_type
        TEXT actor_username
        TEXT record_id
        TEXT accession_number
        TEXT study_instance_uid
        TEXT source_tier
        TEXT target_tier
        TEXT details
        TEXT created_at
    }

    ai_drafts {
        INTEGER id PK
        TEXT record_id FK
        TEXT accession_number
        TEXT study_instance_uid
        TEXT model
        TEXT source
        INTEGER overall_confidence
        TEXT severity
        TEXT severity_reason
        INTEGER critical_flag
        TEXT findings_json
        TEXT impression
        TEXT summary
        TEXT recommendation
        INTEGER used_in_report
        TEXT generated_by
        TEXT created_at
    }

    hl7_messages {
        INTEGER id PK
        TEXT msg_type
        TEXT accession_number
        TEXT mrn
        TEXT ack_status
        TEXT raw_message
        TEXT actor_username
        TEXT created_at
    }

    app_settings {
        TEXT key PK
        TEXT value
        TEXT updated_by
        TEXT updated_at
    }

    ai_schedule_proposals {
        INTEGER id PK
        TEXT record_id FK
        TEXT accession_number
        TEXT thread_id UK
        TEXT status
        TEXT proposed_date
        TEXT proposed_time
        TEXT proposed_room
        TEXT proposed_ae_title
        TEXT proposed_floor
        TEXT completeness_status
        TEXT readiness_status
        INTEGER confidence_score
        TEXT rationale
        TEXT payload_json
        TEXT reviewed_by
        TEXT reviewed_at
        TEXT created_at
        TEXT updated_at
    }

    acquire_check_records {
        INTEGER id PK
        TEXT record_id UK
        TEXT accession_number
        TEXT thread_id
        TEXT status
        TEXT recommended_protocol_id
        TEXT recommended_protocol_name
        INTEGER radiologist_approval_required
        TEXT protocol_approval_status
        TEXT qc_result
        INTEGER repeat_requested
        INTEGER dose_alert
        REAL dlp_mgycm
        REAL drl_dlp_mgycm
        REAL percent_of_drl
        TEXT payload_json
        TEXT signed_off_by
        TEXT signed_off_at
        TEXT created_at
        TEXT updated_at
    }
```

### Schema Summary & Indexes

1. **`users`**: Clinical staff and admin accounts (`ADMIN`, `DOCTOR`, `TECHNOLOGIST`, `RADIOLOGIST`, `SCHEDULING_COORDINATOR`) with `bcryptjs` hashes.
2. **`patients`** (50 seeded rows): Demographics, contact info, language/interpreter flags, emergency contact.
3. **`encounters`** (50 seeded rows): Facility (`DAL`, `PLN`, `FTW`), location, attending provider, payer, and authorization status.
4. **`radiology_orders`** (50 seeded rows): Clinical safety screening, placer/filler/accession identifiers, procedure metadata, MWL scheduling (`scheduled_location` normalized with canonical lowercase floor tags), arrival & technologist acquisition metadata (`arrived_date_time`, `tech_images_acquired`, `tech_contrast_used`, `tech_dose_dlp`, `tech_notes`), DICOM execution, plus RIS↔PACS tracking (`pacs_tier` in `ACTIVE | ARCHIVE | NONE`, `pacs_instance_count`, `pacs_last_synced_at`).
5. **`radiology_reports`** (36 seeded rows): Structured diagnostic reports (`Draft`, `Preliminary`, `Final`), `critical_finding_flag`, `signed_date_time`, AI provenance (`ai_assisted`), critical acknowledgement (`critical_acknowledged`, `critical_ack_by`, `critical_ack_at`), and distribution tracking (`distributed_channels`, `distributed_at`).
6. **`audit_logs`**: Tracks order creation, MWL sync, exam execution, AI provisional drafts, AI schedule proposals/confirmations/rejections (`AI_SCHEDULE_PROPOSED`, `AI_SCHEDULE_CONFIRMED`, `AI_SCHEDULE_REJECTED`), AI Acquire & Check events (`AI_PROTOCOL_RECOMMENDED`, `AI_ACQUIRE_QC_EVALUATED`, `AI_DOSE_ALERT`, `AI_QC_SIGNED_OFF`, `AI_REPEAT_REQUESTED`, `AI_PROTOCOL_APPROVED`, `AI_ACQUIRE_ESCALATED`), report signing/distribution/acknowledgement, `ORTHANC_WEBHOOK_STABLE_STUDY`, and `PACS_VERIFIED_MOVE`.
7. **`ai_drafts`**: Persists `PersistAI RadAssist` (or external AI endpoint) provisional drafts per `record_id` (`overall_confidence`, `severity`, `severity_reason`, `critical_flag`, `findings_json`, `impression`, `summary`, `recommendation`, `used_in_report`) and serves live AI insights to PersistentVision by `study_instance_uid`.
8. **`hl7_messages`** (12 seeded rows; 10 `AA – Accepted`, 2 `AE – Error`): Stores generated HL7 v2.5 messages (`ADT^A04`, `ORM^O01`, `SIU^S12`, `ORU^R01`), ACK statuses, and raw `MSH`/`PID`/`ORC`/`OBR`/`SCH`/`OBX` segments for `/hl7` monitoring and resend.
9. **`app_settings`** (4 seeded keys): Runtime integration settings (`pacs_url_template`, `ai_endpoint_url`, `order_access_agent_url`, `acquire_check_agent_url`) managed in `/admin`.
10. **`ai_schedule_proposals`**: Persists Project 4 LangGraph scheduling proposals (`PENDING_CONFIRMATION`, `CONFIRMED`, `REJECTED`), keyed by `thread_id` and `record_id`, storing proposed slot, floor, completeness/readiness summaries, confidence score, rationale, full JSON payload, and coordinator review metadata.
11. **`acquire_check_records`**: Persists Project 5 LangGraph Acquire & Check records (`PROTOCOL_ONLY`, `PENDING_SIGNOFF`, `SIGNED_OFF`, `REPEAT_REQUESTED`, `ESCALATED`), keyed uniquely by `record_id` with `thread_id`, recommended protocol metadata, radiologist approval gating (`radiologist_approval_required`, `protocol_approval_status`), `qc_result`, `repeat_requested`, `dose_alert`, `dlp_mgycm`, `drl_dlp_mgycm`, `percent_of_drl`, full `payload_json`, and sign-off tracking (`signed_off_by`, `signed_off_at`).

**Indexes:** `idx_orders_mrn`, `idx_orders_accession`, `idx_orders_modality`, `idx_orders_status`, `idx_orders_scheduled`, `idx_orders_pacs_tier`, `idx_encounters_mrn`, `idx_reports_record`, `idx_reports_accession`, `idx_ai_drafts_record`, `idx_ai_drafts_study_uid`, `idx_hl7_msg_type`, `idx_hl7_ack_status`, `idx_ai_sched_record_status`, `idx_ai_sched_date_status`, `idx_acquire_check_status`, `idx_acquire_check_qc`.

---

## 4. Bidirectional RIS ↔ Orthanc Active Sync Flow

```mermaid
flowchart TD
    Doctor["Doctor / Admin creates or schedules order in RIS (/orders)"]
    OrdersAPI["POST /api/orders or PATCH /api/orders/[recordId]"]
    SQLiteOrder["Save Order in SQLite (pacs_tier = NONE)"]
    MWLPush["POST http://127.0.0.1:8042/ris-sync/worklist (Basic Auth: ris_service)"]
    WriteWL["orthanc_server.py writes DICOM .wl to orthanc-active/worklists/{Accession}.wl"]
    Scanner["Imaging Modality queries MWL via C-FIND (:4242)"]
    Tech["Technologist runs exam in RIS (/worklist -> Start / Complete Exam)"]
    CStore["Modality sends DICOM instances via C-STORE (:4242) or STOW-RS (:8042)"]
    OnStable["Orthanc Active OnStableStudy fires on study completion"]
    Webhook["POST http://127.0.0.1:3006/api/pacs/webhook"]
    UpdateDB["RIS updates pacs_tier=ACTIVE, pacs_instance_count, study_instance_uid, audit_logs"]
    Viewers["Clinician opens PersistentVision (/persistent-vision/index.html) or OHIF (/ohif) from RIS"]

    Doctor --> OrdersAPI
    OrdersAPI --> SQLiteOrder
    OrdersAPI -->|"Non-blocking sync"| MWLPush
    MWLPush --> WriteWL
    WriteWL --> Scanner
    Tech --> CStore
    Scanner --> CStore
    CStore --> OnStable
    OnStable -->|"Non-blocking (timeout 2.5s)"| Webhook
    Webhook --> UpdateDB
    UpdateDB --> Viewers
```

### Offline Resilience & Live RIS → PersistentVision AI Insights Bridge
- **If Orthanc Active is offline during RIS order creation/scheduling:** [`syncOrderToActiveMwl()`](ris/src/lib/pacs-client.ts) returns `{ synced: false, offline: true }` without failing the SQLite transaction.
- **If RIS is offline when Orthanc stabilizes a study:** `PacsStore._fire_stable_webhook()` inside [`orthanc-active/scripts/orthanc_server.py`](orthanc-active/scripts/orthanc_server.py) and [`orthanc-archive/scripts/orthanc_server.py`](orthanc-archive/scripts/orthanc_server.py) catches request exceptions so DICOM ingestion never fails.
- **Live RIS → PersistentVision AI Insights Bridge (`/api/ai/study-insight/{studyUid}` ↔ `/ris-sync/ai-insight/{studyUid}`):**
  1. In [`ris/src/app/(portal)/reports/page.tsx`](ris/src/app/(portal)/reports/page.tsx), generating a **PersistAI RadAssist** provisional draft (`POST /api/ai/provisional-report`) persists an `ai_drafts` row keyed by `record_id` and `study_instance_uid`.
  2. When a clinician opens the study in PersistentVision (`V.open(uid)` in [`orthanc-active/viewer/persistent_vision.html`](orthanc-active/viewer/persistent_vision.html) or [`orthanc-archive/viewer/persistent_vision.html`](orthanc-archive/viewer/persistent_vision.html)), `ORTHANC.fetchAiInsight(uid)` issues a non-blocking `GET /ris-sync/ai-insight/{studyUid}` request to the Orthanc server (`:8042` or `:8043`).
  3. `OrthancHandler.do_GET` proxies to `${store.ris_base_url}/api/ai/study-insight/{studyUid}` (derived from `RisWebhookUrl`, fallback `http://127.0.0.1:3006`) using Basic Auth (`store.ris_service_auth`: `ris_service` / `RisSync@123`).
  4. When RIS returns `status: "available"`, Orthanc relays the JSON (`result`: `summary`, `recommendation`, `severity`, `severityReason`, `confidence`, `model`, `source`, `createdAt`, `impression`, `critical`), and PersistentVision caches it in `ORTHANC.aiInsights`, attaches `st.aiAnalysis`, and immediately calls `renderViewerAI(V.study)`. If RIS is offline or no draft exists, Orthanc returns `HTTP 200 {"status": "fallback"}` so the viewer smoothly falls back to its local deterministic simulation.

---

## 4b. PersistRIS v2 Clinical & Integration Modules

- **Scheduling & Arrival Desk ([`ris/src/app/(portal)/schedule/page.tsx`](ris/src/app/(portal)/schedule/page.tsx)):** Date navigation with active-date quick jumps, Unscheduled Orders Queue (`POST /api/schedule` with 30-minute `07:00`–`21:30` slots, `409` room/time conflict detection, MWL `.wl` push, and `SIU^S12` HL7 emission), Daily Arrival Desk (`PATCH /api/schedule` `{ action: 'ARRIVE' }` emitting `ORM^O01`), and a color-coded 30-minute Room Schedule Grid.
- **HL7 v2.5 Interface Monitor ([`ris/src/app/(portal)/hl7/page.tsx`](ris/src/app/(portal)/hl7/page.tsx)):** Tracks `ADT^A04` (patient registration), `ORM^O01` (orders/arrivals/cancellations), `SIU^S12` (scheduling), and `ORU^R01` (report distribution) messages with KPI counts, raw segment inspection, and one-click resend (`POST /api/hl7/[id]/resend`) transitioning `AE – Error` to `AA – Accepted`.
- **PersistAI RadAssist & Report Distribution ([`ris/src/app/(portal)/reports/page.tsx`](ris/src/app/(portal)/reports/page.tsx)):** Three-pane reporting workstation with **PersistAI RadAssist** (rules-based clinical NLP in [`ris/src/lib/ai-agent.ts`](ris/src/lib/ai-agent.ts) or external `ai_endpoint_url`), **Sign & Next**, **Prior Exams** quick-links, Printable Formatted Report modal, **Critical Acknowledgement** (`POST /api/reports/[reportId]/acknowledge`), and **Distribute Report** (`POST /api/reports/[reportId]/distribute` emitting `ORU^R01`).
- **Admin Integrations ([`ris/src/app/(portal)/admin/page.tsx`](ris/src/app/(portal)/admin/page.tsx)):** Configures `pacs_url_template` (`{mrn}`, `{acc}`, `{studyUid}`), `ai_endpoint_url`, `order_access_agent_url` (`http://127.0.0.1:8090`), and `acquire_check_agent_url` (`http://127.0.0.1:8091`) via `GET/PUT /api/settings`.

---

## 4c. Project 4 — Order & Access Agent (`order-access-agent/` on `:8090`) & Purple AI Scheduling Workflow

Project 4 is a standalone Python 3.12 + FastAPI + LangGraph microservice ([`order-access-agent/app/main.py`](order-access-agent/app/main.py)) running on `http://127.0.0.1:8090` with CORS enabled for `localhost:3006` / `127.0.0.1:3006`.

### 3-Agent LangGraph `StateGraph` & `SqliteSaver` Checkpointer

Defined in [`order-access-agent/app/graph.py`](order-access-agent/app/graph.py) (`OrderAccessWorkflowService`), every scheduling request executes a stateful 4-node graph persisted in `order-access-agent/data/checkpoints.db` via `langgraph.checkpoint.sqlite.SqliteSaver`:

```mermaid
flowchart LR
    Start([START]) --> RC["1. referral_completeness<br/>(Mandatory checks, ACR score,<br/>prior auth, duplicate check)"]
    RC --> SC["2. scheduling_capacity<br/>(Modality + capabilities match,<br/>30-min occupied slot avoidance,<br/>floor proximity scoring)"]
    SC --> PP["3. patient_preparation<br/>(Contrast/allergy/eGFR, MRI safety,<br/>fasting prep, 72h/24h reminders,<br/>readiness & escalation)"]
    PP --> HA["4. human_approval<br/>(langgraph.types.interrupt()<br/>awaiting Coordinator confirm/modify/reject)"]
    HA -->|"Command(resume=...)"| End([END])
```

- **OpenAI Structured Reasoning (`gpt-5`) + Deterministic Guardrails:** Loads `OPENAI_API_KEY`, `OPENAI_MODEL` (default `gpt-5`), `OPENAI_REASONING_EFFORT` (default `low`), and `OPENAI_BASE_URL` from `order-access-agent/.env` or process environment. Across all 3 LangGraph nodes, [`order-access-agent/app/llm.py`](order-access-agent/app/llm.py) uses `ChatOpenAI.with_structured_output(...)` while preserving hard deterministic safety/conflict guardrails, and falls back gracefully to `llm_mode: "rules_fallback"` when no key is configured or OpenAI errors.
- **FastAPI Endpoints:**
  - `GET /health`: Reports service status, `llm_mode` (`openai` | `rules_fallback`), `llm_model`, `openai_configured`, `checkpointer: "sqlite"`, `pending_proposals`, and `resource_count`.
  - `GET /api/v1/resources`: Returns the 19-room Resource Master ([`order-access-agent/app/resources.py`](order-access-agent/app/resources.py)).
  - `POST /api/v1/schedule/propose` & `POST /api/v1/schedule/propose-batch`: Evaluates one or many unscheduled orders against `occupied_slots` and `patient_recent_orders`, returning `PENDING_CONFIRMATION` proposals paused at `interrupt()`.
  - `POST /api/v1/proposals/{thread_id}/decision`: Resumes the checkpointed thread via `Command(resume=...)` with `confirm`, `modify`, or `reject`.
  - `POST /api/v1/intake/iffa`: Converts incidental-finding follow-up (IFFA) triggers into a pre-filled Order & Access record + proposed follow-up slot.

### Canonical Floor-Tagged Rooms

Both [`order-access-agent/app/resources.py`](order-access-agent/app/resources.py) and [`ris/src/lib/room-floors.ts`](ris/src/lib/room-floors.ts) (`withFloorTag()`, `extractFloorTag()`) enforce lowercase parenthesized floor suffixes across seeded orders, [`ris/src/app/(portal)/orders/page.tsx`](ris/src/app/(portal)/orders/page.tsx) `PROCEDURE_PRESETS`, and scheduling capacity scoring (preferring `(ground floor)` / `(1st floor)` for ED/STAT/wheelchair/stretcher patients):

| Floor Tag | Canonical Modality Rooms |
| :--- | :--- |
| `(ground floor)` | `ED CT Scanner 1`, `ED CT Suite 1`, `X-Ray Room 1`, `X-Ray Room 3`, `Radiography Room 1`, `Portable Unit 2` |
| `(1st floor)` | `CT Room 2`, `Main CT Suite 1`, `MRI Room 1`, `MRI Room 2`, `Main MRI Bay 2`, `Pediatric MRI 1` |
| `(2nd floor)` | `Ultrasound Room 1`, `Ultrasound Room 2`, `Mammo Suite A`, `Breast Center Suite A` |
| `(3rd floor)` | `PET/CT Suite 1`, `Nuclear Med PET Bay`, `Unit 3B Bed 12` |

### RIS Purple AI Scheduling Confirmation Workflow

1. **Order Placement & Auto-Proposal ([`ris/src/app/api/orders/route.ts`](ris/src/app/api/orders/route.ts)):** When an order is placed in `Ordered` status, RIS triggers a non-blocking Project 4 proposal stored in `ai_schedule_proposals` (if `:8090` is offline, order creation still succeeds normally).
2. **Batch & On-Demand AI Proposals ([`ris/src/app/api/schedule/ai-propose/route.ts`](ris/src/app/api/schedule/ai-propose/route.ts)):** Coordinators (`SCHEDULING_COORDINATOR` or `ADMIN`) can click **Auto AI Schedule** (batch) or per-row **AI Suggest** in [`ris/src/app/(portal)/schedule/page.tsx`](ris/src/app/(portal)/schedule/page.tsx) via [`ris/src/lib/order-access-client.ts`](ris/src/lib/order-access-client.ts).
3. **Purple Visual Indicators on `/schedule`:**
   - Header **Order & Access Agent** pill (`OpenAI · <model>`, `Rules Fallback · <model> (no key)`, or `Agent Offline (:8090)`).
   - **AI Scheduling Proposals Pending Coordinator Confirmation** queue and per-row `AI Proposed · <date> <time> · <room>` badges with **Review AI Slot**.
   - **30-Minute Room Schedule Grid** renders pending proposals in **purple dashed cards** (`AI Scheduled (Pending Confirmation)`, `border-purple-400 border-dashed bg-purple-50 text-purple-950` with `AI · Confirm` badge) directly in `(slot, room)` cells.
4. **Human-in-the-Loop Confirmation ([`ris/src/app/api/schedule/ai-confirm/route.ts`](ris/src/app/api/schedule/ai-confirm/route.ts)):** Clicking a purple card opens the **AI Schedule Review & Confirmation Modal** displaying the 3-agent summary, clickable alternative slots, and collapsible LangGraph Audit Trace. Coordinators can **Confirm AI Schedule**, **Modify & Confirm** (checking `409` conflicts, emitting HL7 `SIU^S12`, and syncing DICOM MWL `.wl` to Orthanc Active), or **Reject** — resuming the LangGraph thread on `:8090`.

---

## 4d. Project 5 — Acquire & Check Agent (`acquire-check-agent/` on `:8091`) & Stage 2 Workflow

Project 5 is a standalone Python 3.12 + FastAPI + LangGraph microservice ([`acquire-check-agent/app/main.py`](acquire-check-agent/app/main.py)) running on `http://127.0.0.1:8091` with CORS enabled for `localhost:3006` / `127.0.0.1:3006`.

### Parallel 3-Agent LangGraph `StateGraph` & `SqliteSaver` Checkpointer

Defined in [`acquire-check-agent/app/graph.py`](acquire-check-agent/app/graph.py) (`AcquireCheckWorkflowService`), every post-acquisition evaluation executes a parallel fan-out/fan-in graph persisted in `acquire-check-agent/data/checkpoints.db` via `langgraph.checkpoint.sqlite.SqliteSaver`:

```mermaid
flowchart LR
    Start([START]) --> PS["1. protocol_support<br/>(Protocol match, weight/eGFR/allergy/<br/>implant/pregnancy/pediatric adjustments,<br/>scanner AE check, rad approval gating)"]
    PS --> QC["2a. acquisition_qc (Parallel)<br/>(Completeness vs expected images/series,<br/>header consistency, motion/artifact checks,<br/>PASS/WARN/FAIL + Stage 2->6 fault flag)"]
    PS --> DS["2b. dose_stewardship (Parallel)<br/>(CTDIvol/DLP/DAP vs DRL %,<br/>cumulative DLP across priors,<br/>dose alert & contrast status)"]
    QC --> HS["3. human_signoff<br/>(langgraph.types.interrupt()<br/>awaiting sign_off / request_repeat /<br/>approve_protocol / escalate)"]
    DS --> HS
    HS -->|"Command(resume=...)"| End([END])
```

- **OpenAI Structured Reasoning (`gpt-5`) + Deterministic Safety Guardrails:** [`acquire-check-agent/app/config.py`](acquire-check-agent/app/config.py) loads `acquire-check-agent/.env` and falls back to `../order-access-agent/.env` (`OPENAI_API_KEY`, `OPENAI_MODEL` default `gpt-5`, `OPENAI_REASONING_EFFORT` default `minimal`, `OPENAI_TIMEOUT_SECONDS` default `45`). [`acquire-check-agent/app/llm.py`](acquire-check-agent/app/llm.py) uses `ChatOpenAI.with_structured_output(...)` (omitting `temperature` for reasoning models, `max_retries=0`) while preserving deterministic guardrails: OpenAI cannot clear `radiologist_approval_required`, downgrade `FAIL`/`WARN` QC results, or suppress deterministic dose alerts (`% DRL > 100`, cumulative DLP >= 2000, pregnancy + ionizing modality, or pediatric high dose). Gracefully falls back to `llm_mode: "rules_fallback"`.
- **Protocol & DRL Library ([`acquire-check-agent/app/protocols.py`](acquire-check-agent/app/protocols.py)):** Covers 12 standardized protocols and 8 DRL reference levels across `CT`, `MR`, `US`, `CR`, `DX`, `MG`, and `PT` (`CT-CHEST-PE-v2`, `CT-CHEST-LD-v1`, `CT-ABD-PEL-PV-v3`, `CT-HEAD-NC-v2`, `MR-BRAIN-STROKE-v3`, `MR-SPINE-MSK-v2`, `US-ABD-COMP-v1`, `US-PELV-v1`, `CR-CXR-2V-v1`, `DX-MSK-v1`, `MG-SCREEN-TOMO-v2`, `PT-ONC-FDG-v1`).
- **FastAPI Endpoints:**
  - `GET /health`: Reports service status, `llm_mode` (`openai` | `rules_fallback`), `llm_model`, `openai_configured`, `checkpointer: "sqlite"`, `pending_signoffs`, `protocol_count`, and `drl_count`.
  - `GET /api/v1/protocols`: Lists the protocol & DRL catalog.
  - `POST /api/v1/protocol/recommend`: Fast pre-scan protocol selection (`recommend_protocol()`), patient adjustment chips, scanner compatibility, and radiologist approval gating.
  - `POST /api/v1/acquire/evaluate`: Executes the full parallel LangGraph workflow (`protocol_support -> [acquisition_qc, dose_stewardship] -> human_signoff`), pausing at `interrupt()` (`PENDING_SIGNOFF`) with 4 deduplicated `audit_trace` entries (`operator.add`).
  - `POST /api/v1/acquisitions/{thread_id}/decision`: Resumes the checkpointed thread via `Command(resume=...)` for `sign_off` (`SIGNED_OFF`), `request_repeat` (`REPEAT_REQUESTED`), `approve_protocol`, or `escalate` (`ESCALATED`), enforcing HTTP `403` if `approve_protocol` is attempted by a non-`RADIOLOGIST`/`ADMIN` when `radiologist_approval_required` is true.

### RIS Stage 2 Worklist & Stage 2 → 3 / Stage 2 → 6 Handoffs

1. **Modality Worklist Integration ([`ris/src/app/(portal)/worklist/page.tsx`](ris/src/app/(portal)/worklist/page.tsx) & [`ris/src/lib/acquire-check-client.ts`](ris/src/lib/acquire-check-client.ts)):**
   - Header displays the Project 5 health badge (`OpenAI · <model>`, `Rules Fallback · <model> (no key)`, or `Agent Offline (:8091)`).
   - **Pre-Scan AI Protocol Support (`POST /api/worklist/ai-protocol`):** Displays recommended/alternative protocols, patient adjustments, scanner compatibility, and **Approve Protocol** button (`RADIOLOGIST` / `ADMIN` only when deviated).
   - **Post-Scan AI QC & Dose Check (`POST /api/worklist/ai-check`):** Triggered via **Run AI QC & Dose Check** or automatically when completing an exam (`"Run AI QC & Dose Check automatically"` checkbox in Complete Exam modal). Opens the **AI Acquisition QC & Dose Review Modal** with Protocol Support, Acquisition QC (`PASS`/`WARN`/`FAIL`, image/series counts, header consistency), Dose Stewardship (`% of DRL` progress bar, cumulative DLP, Dose Alert banner), and collapsible LangGraph Audit Trace.
   - **Human Sign-Off (`POST /api/worklist/ai-signoff`):** Supports **Sign Off & Release to Reading** (`sign_off`), **Request Repeat Scan** (`request_repeat`, reverting `Completed` orders back to `In Progress` / `STARTED`), **Approve Protocol** (`approve_protocol`), and **Escalate** (`escalate`).
2. **Stage 2 → 3 Reading Handoff ([`ris/src/app/(portal)/reports/page.tsx`](ris/src/app/(portal)/reports/page.tsx)):** `GET /api/reports` attaches `acquire_check` to both `reports` and `pendingOrders`; queue cards and the selected study header display compact `QC PASS`/`WARN`/`FAIL`, `Dose Alert`, `Repeat Req`, and `protocol_used` handoff chips with QC notes tooltips.
3. **Stage 2 → 6 Equipment Service Alert:** When `acquisition_qc.scanner_fault_suspected` is flagged (`handoffs.stage6_equipment`), the review modal surfaces a dedicated Stage 2 → 6 Equipment Service Alert banner identifying the scanner AE Title and recommended service action.

---

## 5. Verified Move Sequence (Active ↔ Archive)

Verified Move is implemented in [`verifiedMoveStudy()`](ris/src/lib/pacs-client.ts#L449) and exposed via [`POST /api/pacs/transfer`](ris/src/app/api/pacs/transfer/route.ts) (`ADMIN` and `RADIOLOGIST` only). Both directions (`ACTIVE -> ARCHIVE` and `ARCHIVE -> ACTIVE`) use the same zero-data-loss verification pipeline:

```mermaid
sequenceDiagram
    actor User as "Admin / Radiologist"
    participant RIS as "RIS API (/api/pacs/transfer)"
    participant Src as "Source Orthanc (:8042 or :8043)"
    participant Dst as "Target Orthanc (:8043 or :8042)"
    participant DB as "RIS SQLite (ris.db)"

    User->>RIS: "POST /api/pacs/transfer { record_id, target_tier }"
    RIS->>RIS: "Verify role in (ADMIN, RADIOLOGIST) & check health of both PACS servers"
    alt Either PACS is offline
        RIS-->>User: "HTTP 503 PACS_OFFLINE (no changes made)"
    else Both PACS servers online
        RIS->>Src: "POST /tools/find + GET /studies/{id}/instances"
        Src-->>RIS: "sourceStudyId + sourceInstanceCount"
        RIS->>Src: "POST /peers/{archive|active}/store { Resources: [sourceStudyId], Synchronous: true }"
        Src->>Dst: "Decompress (if needed) & POST /instances per slice + verify GET /studies/{id}"
        Dst-->>Src: "HTTP 200 Verified"
        Src-->>RIS: "HTTP 200 OK"
        RIS->>Dst: "POST /tools/find + GET /studies/{destStudyId}/instances + GET /studies/{destStudyId}"
        Dst-->>RIS: "destStudyId + destInstanceCount"
        alt destInstanceCount < sourceInstanceCount or destInstanceCount == 0
            RIS-->>User: "HTTP 502 Verification Failed (source study NOT deleted)"
        else Destination verified
            RIS->>Src: "DELETE /studies/{sourceStudyId}"
            Src-->>RIS: "HTTP 200 OK"
            RIS->>DB: "UPDATE radiology_orders SET pacs_tier=target_tier, pacs_instance_count=destInstanceCount"
            RIS->>DB: "INSERT INTO audit_logs (event_type='PACS_VERIFIED_MOVE')"
            RIS-->>User: "HTTP 200 OK + updated order & viewer URLs"
        end
    end
```

---

## 6. Deterministic Excel Pre-Split Specification

All three systems (`ris/scripts/seed-from-xlsx.ts`, `orthanc-active/scripts/seed_synthetic_pacs.py`, and `orthanc-archive/scripts/seed_synthetic_pacs.py`) implement the exact same split across the 50 rows of `Radiology_Orders_Data`:

1. Filter orders where `Order_Status == 'Completed'` and `Result_Status == 'Final'` (**31 rows**).
2. Sort ascending by `(Order_DateTime, Record_ID)`.
3. **Earliest 10 rows -> Orthanc Archive (`pacs_tier = 'ARCHIVE'`)**:
   - `REC-2026-0034`, `REC-2026-0048`, `REC-2026-0025`, `REC-2026-0039`, `REC-2026-0041`, `REC-2026-0045`, `REC-2026-0021`, `REC-2026-0040`, `REC-2026-0006`, `REC-2026-0031`.
4. **Remaining `Completed` / `In Progress` rows -> Orthanc Active (`pacs_tier = 'ACTIVE'`, 29 rows)**.
5. **Remaining `Scheduled` (9) + `Cancelled` (2) rows -> `pacs_tier = 'NONE'` (11 rows)**.
6. **`Scheduled` (9) + `In Progress` (3) rows -> Orthanc Active `.wl` Modality Worklist (12 files)**.

---

## 7. Security & RBAC Matrix

| Capability | `ADMIN` (`admin`) | `SCHEDULING_COORDINATOR` (`coordinator`) | `RADIOLOGIST` (`radiologist`) | `DOCTOR` (`doctor`) | `TECHNOLOGIST` (`technologist`) | `ris_service` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Sign in to RIS Portal (`/login`) | Yes | Yes | Yes | Yes | Yes | No |
| Sign in to Active & Archive `/login` UI or REST (`:8042` / `:8043`) | Yes | No | Yes | Yes | Yes | Yes |
| View Dashboard, Patients, Orders, PACS Health | Yes | Yes | Yes | Yes | Yes | REST only |
| Create / Cancel Radiology Orders & Register Patients | Yes | No | No | Yes | No | No |
| Schedule Orders & Run/Confirm AI Scheduling (`POST /api/schedule`, `/ai-propose`, `/ai-confirm`) | Yes | Yes | No | No | No | No |
| Mark Patient Arrived (`PATCH /api/schedule`) | Yes | Yes | No | No | Yes | No |
| Update Insurance Authorizations / Encounters | Yes | No | No | Yes | No | No |
| Manage MWL Safety Screening & Exam Execution (`/worklist`) | Yes | No | No | No | Yes | No |
| Run AI Protocol Support, QC & Dose Check (`POST /api/worklist/ai-protocol`, `/ai-check`, `sign_off`/`request_repeat`/`escalate`) | Yes | No | Yes | No | Yes | No |
| **Approve Deviated Protocol (`approve_protocol` when `radiologist_approval_required=1`)** | **Yes** | **No (`403`)** | **Yes** | **No (`403`)** | **No (`403`)** | No |
| Generate PersistAI Drafts & Sign Reports (`/reports`) | Yes | No | Yes | No | No | No |
| Acknowledge Critical Results & Distribute Reports | Yes | No | Yes | Yes | No | No |
| **Trigger Verified Move (`POST /api/pacs/transfer`)** | **Yes** | **No (`403`)** | **Yes** | **No (`403`)** | **No (`403`)** | Peer API |
| Manage RIS Users & Integrations (`/admin`, `/api/users`, `PUT /api/settings`) | Yes | No | No | No | No | No |
