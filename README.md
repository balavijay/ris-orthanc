# RIS + Dual-Tier Orthanc PACS Federation & Clinical AI Agents (`ris-orthanc`)

A complete, locally runnable **Radiology Information System (RIS)** federated with two **pure-Python Orthanc-compatible PACS** instances (**Active** hot tier + **Archive** cold tier) and three **LangGraph + FastAPI Clinical AI Agents** (**Order & Access** on `:8090`, **Acquire & Check** on `:8091`, and **Follow-Up & Close / IFFA** on `:8092`) — **no Docker required** — seeded deterministically from [`radiology_orders_synthetic_data_2.xlsx`](radiology_orders_synthetic_data_2.xlsx).

For full system diagrams, SQLite schema, Verified Move sequence, deterministic Excel split rules, LangGraph topologies, and RBAC matrix, see [`ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Linked Projects Overview

| Project | Folder | Description | Documentation |
| :--- | :--- | :--- | :--- |
| **1. RIS Clinical Portal** | [`ris/`](ris/) | Next.js 15 App Router + TypeScript + Tailwind CSS + SQLite (`better-sqlite3` WAL) clinical RIS portal, **PersistAI RadAssist**, Scheduling/Arrival Desk, Modality Worklist, **Follow-Up & Close Orchestrator (`/follow-ups`)**, HL7 v2.5 Monitor & PACS orchestrator | [`ris/README.md`](ris/README.md) |
| **2. Orthanc Active PACS** | [`orthanc-active/`](orthanc-active/) | Pure-Python Orthanc-compatible hot-tier PACS (`StorageCompression: false`), DICOM TCP (`C-ECHO`/`C-STORE`/`C-FIND` MWL), REST/DICOMweb, `STABLE_STUDY` webhooks, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer | [`orthanc-active/README.md`](orthanc-active/README.md) |
| **3. Orthanc Archive PACS** | [`orthanc-archive/`](orthanc-archive/) | Pure-Python Orthanc-compatible cold-tier PACS with `zlib` compression (`StorageCompression: true`), Peer federation, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer | [`orthanc-archive/README.md`](orthanc-archive/README.md) |
| **4. Order & Access Agent** | [`order-access-agent/`](order-access-agent/) | Python 3.12 + FastAPI + LangGraph (`StateGraph`, `interrupt()`, `SqliteSaver`) + OpenAI (`gpt-5` / `rules_fallback`) for Stage 1 referral completeness, floor-aware capacity optimization, patient prep & IFFA intake | [`order-access-agent/README.md`](order-access-agent/README.md) |
| **5. Acquire & Check Agent** | [`acquire-check-agent/`](acquire-check-agent/) | Python 3.12 + FastAPI + LangGraph parallel fan-out (`protocol_support` -> `[acquisition_qc, dose_stewardship]` -> `human_signoff`) + OpenAI (`gpt-5` / `rules_fallback`) for Stage 2 protocol/DRL/QC orchestration | [`acquire-check-agent/README.md`](acquire-check-agent/README.md) |
| **6. Follow-Up & Close Agent** | [`follow-up-close-agent/`](follow-up-close-agent/) | Python 3.12 + FastAPI + LangGraph (`recommendation_extraction` -> `confidence_scoring` -> `human_review [interrupt()]` -> `followup_coordinator` + Overdue Escalation Agent 2C) + YAML `IFU-CONFIDENCE-POC-001` v1.0.0 deterministic scoring for Stage 5 IFFA orchestration | [`follow-up-close-agent/README.md`](follow-up-close-agent/README.md) |

---

## Port & AE Title Summary

| Service | Process | HTTP / Web Port | DICOM Port | DICOM AET | Key URLs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RIS Portal** | Next.js (`ris/`) | `3006` | — | — | `http://localhost:3006` |
| **Orthanc Active PACS** | `orthanc-active/scripts/orthanc_server.py` | `8042` | `4242` | `ORTHANC_ACTIVE` | `http://localhost:8042/ui/app/` |
| **Orthanc Archive PACS** | `orthanc-archive/scripts/orthanc_server.py` | `8043` | `4243` | `ORTHANC_ARCHIVE` | `http://localhost:8043/ui/app/` |
| **Order & Access Agent** | `order-access-agent/app/main.py` | `8090` | — | — | `http://127.0.0.1:8090/health` |
| **Acquire & Check Agent** | `acquire-check-agent/app/main.py` | `8091` | — | — | `http://127.0.0.1:8091/health` |
| **Follow-Up & Close Agent** | `follow-up-close-agent/app/main.py` | `8092` | — | — | `http://127.0.0.1:8092/health` |

---

## Credential Parity Table

Clinical personas (`admin`, `elena`, `daniel`, `ravi`) work identically across the RIS Portal and both Orthanc PACS servers (`RegisteredUsers`), `sofia` is the RIS `SCHEDULING_COORDINATOR`, and `ris_service` handles server-to-server REST, MWL sync, and Orthanc Peer transfers:

| Username | Password | Role / Purpose | Full Name (in RIS) |
| :--- | :--- | :--- | :--- |
| `admin` | `Admin@123` | `ADMIN` — RIS & PACS Administrator | Sarah Jenkins (`ADM-001`) |
| `sofia` | `Sched@123` | `SCHEDULING_COORDINATOR` — Scheduling & Follow-Up Coordinator (RIS Portal) | Sofia Martin (`SCH-301`) |
| `elena` | `Radio@123` | `RADIOLOGIST` — Diagnostic Radiologist | Dr. Victor Sterling (`RAD-901`) |
| `daniel` | `Doctor@123` | `DOCTOR` — Ordering / Attending Physician | Dr. Aris Thorne (`PRV-4410`) |
| `ravi` | `Tech@123` | `TECHNOLOGIST` — Imaging Technologist | Alex Rivera, RT(R)(MR) (`TECH-802`) |
| `ris_service` | `RisSync@123` | Service Account — RIS ↔ Orthanc & Peer Sync (PACS only) | — |

---

## Prerequisites & Windows PowerShell Note

- **Node.js** `20+` (verified on `v24.21.0`)
- **Python** `3.10+` (verified on `3.12.1`)
- **No Docker Desktop required**

> **Tip (Windows PowerShell Execution Policy):** If `npm` or `npx` is blocked by PowerShell script execution policy (`npm.ps1 cannot be loaded because running scripts is disabled on this system`), use **`npm.cmd`** and **`npx.cmd`** (e.g., `npm.cmd install`, `npm.cmd run dev`, `npx.cmd tsc --noEmit`).

---

## Quick Start: Launch All 6 Projects Together

From the repository root (`d:\code\gig\ris-orthanc`):

1. **Install dependencies (first time only):**
   ```powershell
   # Python PACS & seeder dependencies (start-all.ps1 also auto-creates .venv for Projects 2/4/5/6 if missing)
   python -m pip install -r orthanc-active/scripts/requirements.txt

   # RIS Node.js dependencies, SQLite schema & seed, and Next.js build
   cd ris
   Copy-Item .env.example .env.local -ErrorAction SilentlyContinue
   npm.cmd install better-sqlite3
   npm.cmd install
   npm.cmd run db:init
   npm.cmd run db:seed
   npm.cmd run build
   cd ..
   ```
2. **Start all 6 servers in the background (`3006`, `8042`, `8043`, `8090`, `8091`, `8092`):**
   ```powershell
   .\start-all.ps1
   # Or start RIS in dev mode: .\start-all.ps1 -Dev
   ```
   `start-all.ps1` automatically creates `.venv` and installs `requirements.txt` for `order-access-agent`, `acquire-check-agent`, and `follow-up-close-agent` on first launch, records PIDs in `.local-pids.json`, and waits for all 6 HTTP ports (`8042`, `8043`, `3006`, `8090`, `8091`, `8092`).
3. **Seed synthetic DICOM studies & MWL `.wl` files (first time, or to reset PACS data):**
   ```powershell
   python orthanc-active/scripts/seed_synthetic_pacs.py --seed-mwl --seed-studies
   python orthanc-archive/scripts/seed_synthetic_pacs.py --seed-studies
   ```
4. **Stop all 6 servers cleanly when finished:**
   ```powershell
   .\stop-all.ps1
   ```

---

## Clearing All Patient & Clinical Data (All 6 Projects)

To reset all synthetic/clinical patient data across RIS (`ris/data/ris.db`), Orthanc Active & Archive (`index.sqlite3`, DICOM files, `.wl` worklists), and LangGraph checkpoint DBs (`order-access-agent`, `acquire-check-agent`, `follow-up-close-agent`) while preserving RIS `users`, `app_settings`, database schemas, and `.gitkeep` files:

```powershell
# Preview current record/file counts without modifying anything
.\clear-all-patient-data.ps1 -DryRun

# Stop running services and clear all patient/clinical data non-interactively
.\clear-all-patient-data.ps1 -StopServices -Force

# Clear clinical data while preserving ris.db audit_logs
.\clear-all-patient-data.ps1 -StopServices -Force -KeepAuditLogs
```

You can also invoke the cross-platform Python 3.10+ stdlib script directly (`python clear-all-patient-data.py --dry-run` or `--yes`).

---

## Step-by-Step: Run Each Project Individually

If you prefer running each service in its own terminal with live logs:

### Terminal 1 — Project 2: Orthanc Active PACS (`:8042` / `:4242`)
```powershell
python orthanc-active/scripts/orthanc_server.py
```

### Terminal 2 — Project 3: Orthanc Archive PACS (`:8043` / `:4243`)
```powershell
python orthanc-archive/scripts/orthanc_server.py
```

### Terminal 3 — Project 1: RIS Portal (`:3006`)
```powershell
cd ris
npm.cmd run db:init
npm.cmd run db:seed
npm.cmd run db:crud-demo
npm.cmd run dev
```

### Terminal 4 — Project 4: Order & Access Agent (`:8090`)
```powershell
cd order-access-agent
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8090
```

### Terminal 5 — Project 5: Acquire & Check Agent (`:8091`)
```powershell
cd acquire-check-agent
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8091
```

### Terminal 6 — Project 6: Follow-Up & Close Agent (`:8092`)
```powershell
cd follow-up-close-agent
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8092
```

Root convenience wrapper:
```powershell
# Start / Stop all 6 services (3006, 8042/4242, 8043/4243, 8090, 8091, 8092)
powershell -ExecutionPolicy Bypass -File .\start-all.ps1
powershell -ExecutionPolicy Bypass -File .\stop-all.ps1
```

### Verify Health, Seeders & DICOM Operations
```powershell
# HTTP health & /system checks
curl.exe -u ris_service:RisSync@123 http://127.0.0.1:8042/system
curl.exe -u ris_service:RisSync@123 http://127.0.0.1:8043/system
curl.exe http://127.0.0.1:8090/health
curl.exe http://127.0.0.1:8091/health
curl.exe http://127.0.0.1:8092/health

# Run Project 6 unit & workflow tests
cd follow-up-close-agent
.\.venv\Scripts\pytest.exe -v
cd ..

# Dry-run split inspection (works offline too)
python orthanc-active/scripts/seed_synthetic_pacs.py --dry-run
python orthanc-archive/scripts/seed_synthetic_pacs.py --dry-run --seed-mwl

# Live DICOM C-ECHO & Modality Worklist C-FIND
python orthanc-active/scripts/seed_synthetic_pacs.py --echo --find-mwl
python orthanc-archive/scripts/seed_synthetic_pacs.py --echo
```

Expected seeded counts:
- **RIS (`ris/data/ris.db`)**: `5` users (`admin`, `sofia`, `elena`, `daniel`, `ravi`), `50` patients, `50` encounters, `50` orders (`10 ARCHIVE`, `29 ACTIVE`, `11 NONE`), `36` reports (`31 Final`, `5 Preliminary`), `12` HL7 v2.5 messages (`10 AA – Accepted`, `2 AE – Error`), `5` `app_settings` keys (`pacs_url_template`, `ai_endpoint_url`, `order_access_agent_url`, `acquire_check_agent_url`, `follow_up_close_agent_url`).
- **Orthanc Active (`orthanc-active/orthanc-storage/`)**: `29` uncompressed studies + `12` `.wl` files in `orthanc-active/worklists/`.
- **Orthanc Archive (`orthanc-archive/orthanc-storage/`)**: `10` earliest `Final` studies stored with `zlib` compression.

---

## Project 6 — Follow-Up & Close Agent (IFFA) & `/follow-ups` Workflow

- **3-Agent LangGraph + YAML `IFU-CONFIDENCE-POC-001` (`v1.0.0`) Topology ([`follow-up-close-agent/`](follow-up-close-agent/)):**
  - `recommendation_extraction` (**Agent 2A**): Extracts the 6-field recommendation (`finding`, `location`, `size`, `next_exam`, `interval`, `action`), source evidence character span, guideline match (Fleischner 2017, Lung-RADS, ACR incidental findings, BI-RADS), comparison status, negation (`DO_NOT_CREATE_CASE`), and duplicate active cases (`LINK_TO_EXISTING_CASE`).
  - `confidence_scoring`: Deterministic scoring from [`resources/incidental_followup_confidence_rules.yaml`](resources/incidental_followup_confidence_rules.yaml) across **7 weighted components** (`model_confidence` 30%, `evidence_quality` 20%, `image_quality` 15%, `metadata_completeness` 10%, `image_report_agreement` 10%, `rule_applicability` 10%, `identity_integrity` 5%), **5 penalties**, and **5 hard-stops** (`PATIENT_IDENTITY_CONFLICT`, `SOURCE_EVIDENCE_MISSING`, `UNSUPPORTED_FINDING`, `CRITICAL_IMAGE_QUALITY_FAILURE`, `INVALID_MODEL_VERSION`), routing into 4 bands: `HIGH` (90–100, `GREEN`), `MEDIUM` (75–89.99, `AMBER`), `LOW` (50–74.99, `ORANGE`, approval blocked), and `VERY_LOW` (0–49.99, `RED`, approval blocked). *Workflow routing score only — not a diagnostic probability.*
  - `human_review` (`langgraph.types.interrupt()`): Enforces `expected_row_version` (`409` on conflict), mandatory source-evidence acknowledgement (`422` if unreviewed), administrative approval blocks on `LOW`/`VERY_LOW`/hard-stops (`403`), and `RADIOLOGIST`/`DOCTOR`-only `clinical_resolve` (`403` for other roles).
  - `followup_coordinator` (**Agent 2B**) & **Overdue Escalation (Agent 2C)**: Executes Stage 5→1 follow-up order creation (`REC-IFFA-...` + Project 4 `/api/v1/intake/iffa` purple slot proposal on `/schedule`), Stage 5→4 radiology addendum (`addendum_requested=1`) or escalation, patient reminders, valid closures (`Deceased`, `Moved`, `Declined`, `Care transferred`), and 3-tier overdue escalation (`Coordinator` → `Referring Provider` → `Department Lead / Quality Team` after a 3-day grace period).
- **SQLite Persistence & RIS `/follow-ups` Orchestrator:**
  - Cases persist in `ris/data/ris.db` table `follow_up_cases` (with optimistic `row_version` and all 13 `persisted_output` YAML fields).
  - **Stage Hand-offs:** Signing a report `Final` in `/reports` (Stage 4→5) triggers automatic extraction (or click **Extract Follow-Up (IFFA)**); `Return to radiology` flags **Addendum Requested (Stage 5 → 4)** in `/reports`; `Plan next visit` schedules a follow-up order in Stage 1 that auto-completes the follow-up case when the follow-up report is signed `Final`; `/follow-ups` displays a 5-card Stage 5→6 Sentinel KPI strip and **Load Demo Cases** (`POST /api/follow-ups/demo-seed`).
  - **RBAC:** Accessible to `ADMIN` (`admin`), `SCHEDULING_COORDINATOR` (`sofia`), `RADIOLOGIST` (`elena`), and `DOCTOR` (`daniel`); `TECHNOLOGIST` (`ravi`) is restricted (`403`). Only `RADIOLOGIST` and `DOCTOR` can execute `clinical_resolve`.

---

## Key PersistRIS v2 Capabilities & AI Insights Bridge

- **Scheduling & Patient Arrival Desk (`/schedule`):** Unscheduled order queue, 30-minute visual Room / AE Title schedule grid (`07:00`–`21:30`) with `409` slot-conflict checks, live `.wl` MWL + `SIU^S12` emission (`POST /api/schedule`), and technologist `Arrived` check-in with `ORM^O01` (`PATCH /api/schedule`).
- **HL7 v2.5 Interface Monitor (`/hl7`):** Live feed of `ADT^A04`, `ORM^O01`, `SIU^S12`, and `ORU^R01` messages with segment viewer (`MSH`/`PID`/`ORC`/`OBR`/`SCH`/`OBX`) and one-click resend (`POST /api/hl7/[id]/resend`) for `AE – Error` messages.
- **PersistAI RadAssist & Report Distribution (`/reports`):** Side-by-side provisional AI draft generator (`POST /api/ai/provisional-report` persisted to `ai_drafts`, or external AI endpoint configured in `/admin`), confidence ring & per-finding insertion (`ai_assisted` provenance), **Sign & Next**, **Prior Exams**, printable report modal, **Critical Acknowledgement** (`/api/reports/[reportId]/acknowledge`), and **Distribute Report** (`/api/reports/[reportId]/distribute` emitting `ORU^R01`).
- **Admin Integrations (`/admin`):** Configurable **PACS Viewer URL Template** (`{mrn}`, `{acc}`, `{studyUid}`), **External AI Agent Endpoint URL**, **Order & Access Agent URL** (`:8090`), **Acquire & Check Agent URL** (`:8091`), and **Follow-Up & Close Agent URL** (`:8092`) via `GET/PUT /api/settings`.
- **Live RIS → PersistentVision AI Insights Bridge:** Opening a study in PersistentVision (`V.open(uid)`) calls `ORTHANC.fetchAiInsight(uid)` → `GET /ris-sync/ai-insight/{studyUid}` on Orthanc (`:8042` / `:8043`), which proxies via Basic Auth (`ris_service`) to RIS `GET /api/ai/study-insight/{studyUid}` and populates the PersistentVision **AI Insights** panel (`Summary`, `Severity`, `Recommendation`, `Reason`) with automatic `{"status": "fallback"}` resilience if RIS is offline or no draft exists.

---

## Launching the Built-In PACS Explorer & PersistentVision DICOM Viewer

1. Sign into the RIS Portal at **`http://localhost:3006`** (e.g., `elena` / `Radio@123` or `admin` / `Admin@123`).
2. Open **`/orders`**, **`/reports`**, or **`/pacs`**.
3. For any order with `pacs_tier` = `ACTIVE` or `ARCHIVE`, click **PersistentVision**, **OHIF**, or **OE2**:
   - **Active Explorer UI:** `http://localhost:8042/ui/app/`
   - **Active PersistentVision Viewer:** `http://localhost:8042/persistent-vision/index.html?study=<StudyInstanceUID>`
   - **Archive Explorer UI:** `http://localhost:8043/ui/app/`
   - **Archive PersistentVision Viewer:** `http://localhost:8043/persistent-vision/index.html?study=<StudyInstanceUID>`
   - Unauthenticated browser requests redirect to each Orthanc server's **`/login`** cookie-auth page (`http://localhost:8042/login` or `http://localhost:8043/login`, backed by `POST /auth/login` and an `HttpOnly` `orthanc_session` cookie). Sign in with any account from the Credential Parity Table (REST/DICOMweb APIs also support HTTP Basic Auth).
   - **PersistentVision** provides multi-viewport layouts (`1×1`–`2×3`), Window/Level presets, Pan/Zoom/Stack Scroll, Cine Play/Pause, Length/Angle/Rectangle ROI measurements, Invert/Rotate/Flip, a live DICOM Tag Inspector, PNG snapshot export, **AI Insights**, and header links back to **Explorer**, **RIS Portal**, and **Sign Out** (`POST /auth/logout`).

---

## Testing Verified Move (Active ↔ Archive)

With all 3 services running and seeded:

1. Sign into the RIS Portal (`http://localhost:3006`) as **`admin`** (`Admin@123`) or **`elena`** (`Radio@123`).
2. Navigate to **`/pacs`** (PACS & Archive Manager) — confirm **Orthanc Active (`ORTHANC_ACTIVE`)** shows `29` studies and **Orthanc Archive (`ORTHANC_ARCHIVE`)** shows `10` studies (`zlib` compressed).
3. Click **Move to Archive** on any `ACTIVE` study (you can also trigger this from the Explorer UI at `:8042/ui/app/`):
   - RIS locates the study on `orthanc-active`, invokes `POST /peers/archive/store` (`Synchronous: true`), verifies the destination study & instance count on `orthanc-archive`, deletes the local copy on `orthanc-active`, updates SQLite `pacs_tier = 'ARCHIVE'`, and writes a `PACS_VERIFIED_MOVE` entry in `audit_logs`.
   - Click **PersistentVision** / **OHIF** on the moved study to verify it now opens from `:8043`.
4. Click **Restore to Active** on any `ARCHIVE` study to execute the reverse Verified Move back to `orthanc-active` (`:8042`).
5. **RBAC check:** Sign in as `daniel` (`Doctor@123`) or `ravi` (`Tech@123`) — `/pacs` displays a read-only tier badge and `POST /api/pacs/transfer` enforces HTTP `403 Forbidden`.
