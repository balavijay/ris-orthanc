# RIS Clinical Portal (`ris/`)

Next.js 15 (App Router, TypeScript, Tailwind CSS) Radiology Information System backed by local SQLite (`ris/data/ris.db` via `better-sqlite3` in WAL mode) and integrated with the pure-Python **Orthanc Active** (`:8042`) and **Orthanc Archive** (`:8043`) PACS servers.

---

## Setup & Environment

> **Windows PowerShell Note:** If script execution policy blocks `npm` or `npx`, use **`npm.cmd`** and **`npx.cmd`** for all commands below.

1. **Install dependencies:**
   ```powershell
   cd ris
   npm.cmd install
   ```
2. **Configure environment variables:**
   ```powershell
   Copy-Item .env.example .env.local
   ```
   Default variables in [`.env.example`](.env.example):
   - `JWT_SECRET` — HS256 secret for `ris_session` cookies
   - `RIS_DB_PATH=./data/ris.db`
   - `ORTHANC_ACTIVE_URL=http://localhost:8042` / `ORTHANC_ACTIVE_PUBLIC_URL=http://localhost:8042`
   - `ORTHANC_ARCHIVE_URL=http://localhost:8043` / `ORTHANC_ARCHIVE_PUBLIC_URL=http://localhost:8043`
   - `ORTHANC_SERVICE_USER=ris_service` / `ORTHANC_SERVICE_PASSWORD=RisSync@123`
   - `ORTHANC_ACTIVE_PEER_NAME=active` / `ORTHANC_ARCHIVE_PEER_NAME=archive`

---

## SQLite Database Scripts

All database scripts run via `tsx` from `ris/package.json`:

| Command | Script | Purpose |
| :--- | :--- | :--- |
| `npm.cmd run db:init` | [`scripts/init-db.ts`](scripts/init-db.ts) | Creates `ris/data/ris.db`, enables WAL & foreign keys, creates all 9 tables + 13 indexes and runs idempotent column migrations |
| `npm.cmd run db:seed` | [`scripts/seed-from-xlsx.ts`](scripts/seed-from-xlsx.ts) | Seeds 4 users, 50 patients, 50 encounters, 50 orders (deterministic `10 ARCHIVE / 29 ACTIVE / 11 NONE` split), 36 radiology reports, 12 HL7 v2.5 messages (10 `AA – Accepted`, 2 `AE – Error`), and 2 `app_settings` keys from `../radiology_orders_synthetic_data_2.xlsx` |
| `npm.cmd run db:crud-demo` | [`scripts/crud-operations.ts`](scripts/crud-operations.ts) | Exports modular CRUD helpers and runs a non-destructive create/read/update/sign/delete verification cycle |

Other useful commands:
```powershell
npx.cmd tsc --noEmit   # Typecheck TypeScript
npm.cmd run build      # Production Next.js build
npm.cmd run dev        # Start development server on http://localhost:3006
npm.cmd run start      # Start production server on http://localhost:3006
```

---

## SQLite Schema Summary (`ris/data/ris.db`)

Defined in [`src/lib/schema.ts`](src/lib/schema.ts):

- **`users`**: Staff accounts (`ADMIN`, `DOCTOR`, `TECHNOLOGIST`, `RADIOLOGIST`) with `bcryptjs` password hashes.
- **`patients`**: 50 patient demographics records (`mrn` PK, name, DOB, sex, address, phone, email, preferred language, interpreter flag, emergency contact).
- **`encounters`**: 50 hospital encounters (`encounter_id` PK, `mrn` FK, facility `DAL`/`PLN`/`FTW`, location, attending provider, payer, authorization status/number).
- **`radiology_orders`**: 50 radiology orders (`record_id` PK, `mrn` FK, `encounter_id` FK, `accession_number` UNIQUE, safety screening fields, CPT/procedure info, modality, priority, MWL fields, `study_instance_uid`, execution timestamps, `arrived_date_time`, technologist acquisition fields `tech_images_acquired` / `tech_contrast_used` / `tech_dose_dlp` / `tech_notes`, `pacs_tier` in `ACTIVE|ARCHIVE|NONE`, `pacs_instance_count`, `pacs_last_synced_at`).
- **`radiology_reports`**: 36 structured reports (`report_id` PK, `record_id` FK, `accession_number` FK, `clinical_history`, `technique`, `findings`, `impression`, `critical_finding_flag`, `report_status` in `Draft|Preliminary|Final`, `signed_date_time`, `ai_assisted`, `critical_acknowledged`, `critical_ack_by`, `critical_ack_at`, `distributed_channels`, `distributed_at`).
- **`audit_logs`**: Full clinical & PACS audit trail (order creation, MWL sync, exam execution, AI provisional drafts, report signing/distribution/acknowledgement, Orthanc `STABLE_STUDY` webhooks, `PACS_VERIFIED_MOVE`).
- **`ai_drafts`**: Stores **PersistAI RadAssist** (or external AI endpoint) provisional report drafts (`record_id` UNIQUE FK, `accession_number`, `study_instance_uid`, `model`, `source`, `overall_confidence`, `severity`, `severity_reason`, `critical_flag`, `findings_json`, `impression`, `summary`, `recommendation`, `used_in_report`, `generated_by`, `created_at`).
- **`hl7_messages`**: 12 seeded HL7 v2.5 messages (`ADT^A04`, `ORM^O01`, `SIU^S12`, `ORU^R01`) with `accession_number`, `mrn`, `ack_status` (`AA – Accepted` / `AE – Error`), `raw_message`, `actor_username`, and `created_at`.
- **`app_settings`**: Key-value integration settings (`pacs_url_template`, `ai_endpoint_url`, `updated_by`, `updated_at`).

---

## Seeded Clinical Personas (4 Users)

| Username | Password | Role | Full Name | Provider / Tech ID | Department |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `radiologist` | `Radio@123` | `RADIOLOGIST` | Dr. Victor Sterling | `RAD-901` | Diagnostic Radiology |
| `doctor` | `Doctor@123` | `DOCTOR` | Dr. Aris Thorne | `PRV-4410` | Internal Medicine |
| `technologist` | `Tech@123` | `TECHNOLOGIST` | Alex Rivera, RT(R)(MR) | `TECH-802` | Imaging Operations |
| `admin` | `Admin@123` | `ADMIN` | Sarah Jenkins | `ADM-001` | RIS / PACS Administration |

*(Both Python Orthanc PACS servers share these 4 accounts plus `ris_service` / `RisSync@123` for server-to-server integration.)*

---

## Portal Pages

- **`/login`** — Clinical sign-in with 1-click quick-fill persona cards
- **`/dashboard`** — 6 clinical/PACS KPI cards plus **AI Provisional Drafts**, **Critical Results**, and **HL7 v2.5 Interface** (`AA` / `AE`) cards, Orthanc Active/Archive live health, modality & facility breakdowns, recent audit/webhook feed
- **`/patients`** — Searchable patient directory with inline multi-column filters (sex, preferred language, allergy status, payer, city, age min/max), allergy/interpreter badges, registration modal (`DOCTOR`/`ADMIN`), and longitudinal history drawer
- **`/schedule`** — Scheduling & Patient Arrival Desk with date quick-jumps, Unscheduled Orders Queue (`POST /api/schedule` with 30-min `07:00`–`21:30` slots, `409` conflict check, MWL `.wl` + `SIU^S12`), Daily Arrival Desk (`Mark Arrived` via `PATCH /api/schedule` + `ORM^O01`), and color-coded 30-minute Room Schedule Grid
- **`/orders`** — Multi-filter order table, 76-field 7-section clinical inspection modal, New Order drawer with CPT presets & live MWL push (`DOCTOR`/`ADMIN`), PersistentVision/OHIF viewer launch, and Archive/Restore actions (`ADMIN`/`RADIOLOGIST`)
- **`/worklist`** — Modality Worklist queue (`Scheduled`/`Arrived`/`In Progress`) filtered by Modality & Station AE Title, safety screening checklist, **Start Exam**, and **Complete Exam** acquisition log modal (`tech_images_acquired`, `tech_contrast_used`, `tech_dose_dlp`, `tech_notes` for `TECHNOLOGIST`/`ADMIN`)
- **`/reports`** — 3-pane Radiologist reading workstation (`All Worklist`/`Finalized`/`Critical Unacknowledged`/`Distributed`), structured report editor, **PersistAI RadAssist** provisional draft side panel (`ai_assisted` provenance), **Sign & Next**, **Prior Exams**, Printable Report modal with **Critical Acknowledgement**, **Distribute Report** (`ORU^R01`), PersistentVision/OHIF viewer launch, and Archive/Restore
- **`/hl7`** — HL7 v2.5 Interface Monitor (`ADT^A04`, `ORM^O01`, `SIU^S12`, `ORU^R01`) with KPI strip, status/type/search filters, Raw HL7 segment inspector modal, and `Resend` action on `AE – Error` messages
- **`/pacs`** — Dual-tier PACS & Archive Manager with live Orthanc health, tier filter, live Orthanc study lookup, PersistentVision/OHIF/OE2 links, Verified Move controls (`ADMIN`/`RADIOLOGIST`), and PACS/Webhook audit table
- **`/admin`** — Admin-only **Integrations Configuration** (`pacs_url_template`, `ai_endpoint_url`), user directory & creation, encounter/authorization editor, and full audit log viewer

---

## API Endpoints Overview

All routes except `/api/auth/login`, `/api/auth/logout`, and `/api/pacs/webhook` require a valid `ris_session` HttpOnly JWT cookie:

| Endpoint | Methods | Allowed Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `/api/auth/login`, `/api/auth/logout`, `/api/auth/me` | `POST`, `POST`, `GET` | Public / Authenticated | Session authentication (`jose` HS256 JWT in `ris_session`) |
| `/api/dashboard` | `GET` | Any authenticated | KPIs (incl. AI drafts, critical results, HL7 totals/errors), modality/facility breakdowns, PACS health, recent audit logs |
| `/api/schedule` | `GET`, `POST`, `PATCH` | `GET`: Any; `POST`: `ADMIN`, `DOCTOR`; `PATCH`: `ADMIN`, `TECHNOLOGIST` | Room schedule grid (`?date=`), schedule slot with `409` conflict check + MWL/`SIU^S12`, and `ARRIVE` check-in + `ORM^O01` |
| `/api/hl7` | `GET` | Any authenticated | Filter HL7 v2.5 messages (`type`, `status`, `search`) and counts |
| `/api/hl7/[id]/resend` | `POST` | Any authenticated | Re-transmit an `AE – Error` HL7 message and transition to `AA – Accepted` |
| `/api/ai/provisional-report` | `GET`, `POST`, `PATCH` | `GET`: Any; `POST`/`PATCH`: `ADMIN`, `RADIOLOGIST` | Fetch, generate (`PersistAI RadAssist` or external `ai_endpoint_url`), or mark `used_in_report` on `ai_drafts` |
| `/api/ai/study-insight/[studyUid]` | `GET` | Authenticated or Basic `ris_service` | Serves RIS AI provisional insight JSON (`status: 'available' | 'none'`) for Orthanc PersistentVision bridge |
| `/api/patients` | `GET`, `POST` | `GET`: Any; `POST`: `ADMIN`, `DOCTOR` | Search/list patients and register new patients |
| `/api/patients/[mrn]` | `GET`, `PATCH` | `GET`: Any; `PATCH`: `ADMIN`, `DOCTOR`, `TECHNOLOGIST` | Patient detail (encounters, orders, reports) & updates |
| `/api/orders` | `GET`, `POST` | `GET`: Any; `POST`: `ADMIN`, `DOCTOR` | Filter orders; create order & push `.wl` to Orthanc Active |
| `/api/orders/[recordId]` | `GET`, `PATCH`, `DELETE` | `GET`/`PATCH`: Any; `DELETE`: `ADMIN`, `DOCTOR` | Full order context, updates/rescheduling + MWL sync, cancel/delete |
| `/api/worklist` | `GET` | Any authenticated | Modality Worklist queue (`Scheduled` / `Arrived` / `In Progress`) & AE titles |
| `/api/worklist/[recordId]` | `PATCH` | `ADMIN`, `TECHNOLOGIST` | `START`, `COMPLETE` (with tech images/contrast/DLP/notes), or `SCREENING_ONLY` exam execution |
| `/api/reports` | `GET`, `POST` | `GET`: Any; `POST`: `ADMIN`, `RADIOLOGIST` | Reading queue (with `ai_draft` & ack/distribution metadata) & create/upsert radiology report |
| `/api/reports/[reportId]` | `PATCH` | `ADMIN`, `RADIOLOGIST` | Update or digitally sign (`Draft`/`Preliminary`/`Final`) report (with `ai_assisted` provenance) |
| `/api/reports/[reportId]/acknowledge` | `POST` | `ADMIN`, `RADIOLOGIST`, `DOCTOR` | Record critical finding clinician acknowledgement |
| `/api/reports/[reportId]/distribute` | `POST` | `ADMIN`, `RADIOLOGIST`, `DOCTOR` | Distribute report across channels (`Portal`, `EMR` [`ORU^R01`], `Patient`, `Print`) |
| `/api/settings` | `GET`, `PUT` | `GET`: Any; `PUT`: `ADMIN` | Read and update `app_settings` (`pacs_url_template`, `ai_endpoint_url`) |
| `/api/users` | `GET`, `POST` | `ADMIN` | List & create RIS clinical users |
| `/api/encounters`, `/api/encounters/[encounterId]` | `GET`, `PATCH` | `ADMIN`, `DOCTOR` | List encounters & update payer authorization / status |
| `/api/audit-logs` | `GET` | Any authenticated | Query clinical, webhook, and PACS transfer audit logs |
| `/api/pacs/health` | `GET` | Any authenticated | Live `/system` & `/statistics` check for Active (`:8042`) & Archive (`:8043`) |
| `/api/pacs/studies` | `GET` | Any authenticated | List orders filtered by PACS tier (`ACTIVE`, `ARCHIVE`, `NONE`) |
| `/api/pacs/study-status/[accession]` | `GET` | Any authenticated | Live study availability & instance count across both Orthanc servers |
| `/api/pacs/transfer` | `POST` | `ADMIN`, `RADIOLOGIST` | Verified Move (`ACTIVE <-> ARCHIVE`); returns `503` if Orthanc is offline |
| `/api/pacs/webhook` | `POST` | Internal PACS callback | Receives `STABLE_STUDY` webhooks from Orthanc Active/Archive & updates SQLite |

---

## PACS & Archive Integration Details

Handled in [`src/lib/pacs-client.ts`](src/lib/pacs-client.ts):

1. **MWL Push on Order Create/Schedule:** Calls `POST http://localhost:8042/ris-sync/worklist` with Basic Auth (`ris_service:RisSync@123`). Orthanc Active writes `{AccessionNumber}.wl` into `orthanc-active/worklists/`. If Orthanc Active is offline, the order is still saved in SQLite and `mwlSync.offline = true` is returned gracefully.
2. **Webhook Sync (`POST /api/pacs/webhook`):** When a study stabilizes in Orthanc Active or Archive, `orthanc_server.py` sends `STABLE_STUDY` with `accessionNumber`, `studyInstanceUID`, `tier`, and `instanceCount`. RIS updates `pacs_tier`, `pacs_instance_count`, `pacs_last_synced_at`, and records an `ORTHANC_WEBHOOK_STABLE_STUDY` entry in `audit_logs`.
3. **Verified Move (`POST /api/pacs/transfer`):** Executes `POST /peers/{target}/store` (`Synchronous: true`) on the source Orthanc, verifies destination `instanceCount >= sourceInstanceCount` via `/tools/find` and `GET /studies/{id}`, deletes the source study only after verification succeeds, updates SQLite, and logs `PACS_VERIFIED_MOVE`.
4. **Built-In Web DICOM Viewers:** Generates direct Viewer links (`/persistent-vision/index.html?study=...`, `/ohif/viewer?StudyInstanceUIDs=...`, and `/ui/app/#/studies/...`) targeting `:8042` (`ACTIVE`) or `:8043` (`ARCHIVE`), protected by each Orthanc server's `/login` cookie authentication (`orthanc_session`), or applies an Admin-configured `pacs_url_template` (`{mrn}`, `{acc}`, `{studyUid}`) from `app_settings`.
5. **Live RIS → PersistentVision AI Insights Bridge:** When PersistentVision opens a study (`V.open(uid)`), `ORTHANC.fetchAiInsight(uid)` queries `GET /ris-sync/ai-insight/{studyUid}` on the Orthanc server, which proxies via Basic Auth (`ris_service`) to `GET /api/ai/study-insight/{studyUid}` in RIS. If an `ai_drafts` record exists, PersistentVision immediately populates its **AI Insights** panel (`Summary`, `Severity`, `Recommendation`, `Reason`); otherwise Orthanc returns `200 {"status": "fallback"}` without blocking viewer rendering.
