# RIS + Dual-Tier Orthanc PACS Federation (`ris-orthanc`)

A complete, locally runnable **Radiology Information System (RIS)** federated with two **pure-Python Orthanc-compatible PACS** instances (**Active** hot tier + **Archive** cold tier) — **no Docker required** — seeded deterministically from [`radiology_orders_synthetic_data_2.xlsx`](radiology_orders_synthetic_data_2.xlsx).

For full system diagrams, SQLite schema, Verified Move sequence, deterministic Excel split rules, and RBAC matrix, see [`ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Linked Projects Overview

| Project | Folder | Description | Documentation |
| :--- | :--- | :--- | :--- |
| **1. RIS Clinical Portal** | [`ris/`](ris/) | Next.js 15 App Router + TypeScript + Tailwind CSS + SQLite (`better-sqlite3` WAL) clinical RIS portal, **PersistAI RadAssist**, Scheduling/Arrival Desk, HL7 v2.5 Monitor & PACS orchestrator | [`ris/README.md`](ris/README.md) |
| **2. Orthanc Active PACS** | [`orthanc-active/`](orthanc-active/) | Pure-Python Orthanc-compatible hot-tier PACS (`StorageCompression: false`), DICOM TCP (`C-ECHO`/`C-STORE`/`C-FIND` MWL), REST/DICOMweb, `STABLE_STUDY` webhooks, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer | [`orthanc-active/README.md`](orthanc-active/README.md) |
| **3. Orthanc Archive PACS** | [`orthanc-archive/`](orthanc-archive/) | Pure-Python Orthanc-compatible cold-tier PACS with `zlib` compression (`StorageCompression: true`), Peer federation, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer | [`orthanc-archive/README.md`](orthanc-archive/README.md) |

---

## Port & AE Title Summary

| Service | Process | HTTP / Web Port | DICOM Port | DICOM AET | Key URLs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RIS Portal** | Next.js (`ris/`) | `3006` | — | — | `http://localhost:3006` |
| **Orthanc Active PACS** | `orthanc-active/scripts/orthanc_server.py` | `8042` | `4242` | `ORTHANC_ACTIVE` | `http://localhost:8042/ui/app/` |
| **Orthanc Archive PACS** | `orthanc-archive/scripts/orthanc_server.py` | `8043` | `4243` | `ORTHANC_ARCHIVE` | `http://localhost:8043/ui/app/` |

---

## Credential Parity Table

All 4 clinical personas work identically across the RIS Portal and both Orthanc PACS servers (`RegisteredUsers`), while `ris_service` is used for server-to-server REST, MWL sync, and Orthanc Peer transfers:

| Username | Password | Role / Purpose | Full Name (in RIS) |
| :--- | :--- | :--- | :--- |
| `admin` | `Admin@123` | `ADMIN` — RIS & PACS Administrator | Sarah Jenkins (`ADM-001`) |
| `radiologist` | `Radio@123` | `RADIOLOGIST` — Diagnostic Radiologist | Dr. Victor Sterling (`RAD-901`) |
| `doctor` | `Doctor@123` | `DOCTOR` — Ordering / Attending Physician | Dr. Aris Thorne (`PRV-4410`) |
| `technologist` | `Tech@123` | `TECHNOLOGIST` — Imaging Technologist | Alex Rivera, RT(R)(MR) (`TECH-802`) |
| `ris_service` | `RisSync@123` | Service Account — RIS ↔ Orthanc & Peer Sync (PACS only) | — |

---

## Prerequisites & Windows PowerShell Note

- **Node.js** `20+` (verified on `v24.21.0`)
- **Python** `3.10+` (verified on `3.12.1`)
- **No Docker Desktop required**

> **Tip (Windows PowerShell Execution Policy):** If `npm` or `npx` is blocked by PowerShell script execution policy (`npm.ps1 cannot be loaded because running scripts is disabled on this system`), use **`npm.cmd`** and **`npx.cmd`** (e.g., `npm.cmd install`, `npm.cmd run dev`, `npx.cmd tsc --noEmit`).

---

## Quick Start: Launch All 3 Projects Together

From the repository root (`d:\code\gig\ris-orthanc`):

1. **Install dependencies (first time only):**
   ```powershell
   # Python PACS & seeder dependencies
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
2. **Start all 3 servers in the background (`8042`, `8043`, `3006`):**
   ```powershell
   .\start-all.ps1
   # Or start RIS in dev mode: .\start-all.ps1 -Dev
   ```
3. **Seed synthetic DICOM studies & MWL `.wl` files (first time, or to reset PACS data):**
   ```powershell
   python orthanc-active/scripts/seed_synthetic_pacs.py --seed-mwl --seed-studies
   python orthanc-archive/scripts/seed_synthetic_pacs.py --seed-studies
   ```
4. **Stop all 3 servers cleanly when finished:**
   ```powershell
   .\stop-all.ps1
   ```

---

## Step-by-Step: Run Each Project Individually (3 Terminals)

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
# Start / Stop all 3 services (RIS on :3006, Orthanc Active on :8042/:4242, Orthanc Archive on :8043/:4243)
powershell -ExecutionPolicy Bypass -File .\start-all.ps1
powershell -ExecutionPolicy Bypass -File .\stop-all.ps1
```

### Verify Health, Seeders & DICOM Operations
```powershell
# HTTP /system checks
curl.exe -u ris_service:RisSync@123 http://127.0.0.1:8042/system
curl.exe -u ris_service:RisSync@123 http://127.0.0.1:8043/system

# Dry-run split inspection (works offline too)
python orthanc-active/scripts/seed_synthetic_pacs.py --dry-run
python orthanc-archive/scripts/seed_synthetic_pacs.py --dry-run --seed-mwl

# Live DICOM C-ECHO & Modality Worklist C-FIND
python orthanc-active/scripts/seed_synthetic_pacs.py --echo --find-mwl
python orthanc-archive/scripts/seed_synthetic_pacs.py --echo
```

Expected seeded counts:
- **RIS (`ris/data/ris.db`)**: `4` users, `50` patients, `50` encounters, `50` orders (`10 ARCHIVE`, `29 ACTIVE`, `11 NONE`), `36` reports (`31 Final`, `5 Preliminary`), `12` HL7 v2.5 messages (`10 AA – Accepted`, `2 AE – Error`), `2` `app_settings` keys (`pacs_url_template`, `ai_endpoint_url`).
- **Orthanc Active (`orthanc-active/orthanc-storage/`)**: `29` uncompressed studies + `12` `.wl` files in `orthanc-active/worklists/`.
- **Orthanc Archive (`orthanc-archive/orthanc-storage/`)**: `10` earliest `Final` studies stored with `zlib` compression.

---

## Key PersistRIS v2 Capabilities & AI Insights Bridge

- **Scheduling & Patient Arrival Desk (`/schedule`):** Unscheduled order queue, 30-minute visual Room / AE Title schedule grid (`07:00`–`21:30`) with `409` slot-conflict checks, live `.wl` MWL + `SIU^S12` emission (`POST /api/schedule`), and technologist `Arrived` check-in with `ORM^O01` (`PATCH /api/schedule`).
- **HL7 v2.5 Interface Monitor (`/hl7`):** Live feed of `ADT^A04`, `ORM^O01`, `SIU^S12`, and `ORU^R01` messages with segment viewer (`MSH`/`PID`/`ORC`/`OBR`/`SCH`/`OBX`) and one-click resend (`POST /api/hl7/[id]/resend`) for `AE – Error` messages.
- **PersistAI RadAssist & Report Distribution (`/reports`):** Side-by-side provisional AI draft generator (`POST /api/ai/provisional-report` persisted to `ai_drafts`, or external AI endpoint configured in `/admin`), confidence ring & per-finding insertion (`ai_assisted` provenance), **Sign & Next**, **Prior Exams**, printable report modal, **Critical Acknowledgement** (`/api/reports/[reportId]/acknowledge`), and **Distribute Report** (`/api/reports/[reportId]/distribute` emitting `ORU^R01`).
- **Admin Integrations (`/admin`):** Configurable **PACS Viewer URL Template** (`{mrn}`, `{acc}`, `{studyUid}`) and **External AI Agent Endpoint URL** (`GET/PUT /api/settings`).
- **Live RIS → PersistentVision AI Insights Bridge:** Opening a study in PersistentVision (`V.open(uid)`) calls `ORTHANC.fetchAiInsight(uid)` → `GET /ris-sync/ai-insight/{studyUid}` on Orthanc (`:8042` / `:8043`), which proxies via Basic Auth (`ris_service`) to RIS `GET /api/ai/study-insight/{studyUid}` and populates the PersistentVision **AI Insights** panel (`Summary`, `Severity`, `Recommendation`, `Reason`) with automatic `{"status": "fallback"}` resilience if RIS is offline or no draft exists.

---

## Launching the Built-In PACS Explorer & PersistentVision DICOM Viewer

1. Sign into the RIS Portal at **`http://localhost:3006`** (e.g., `radiologist` / `Radio@123` or `admin` / `Admin@123`).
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

1. Sign into the RIS Portal (`http://localhost:3006`) as **`admin`** (`Admin@123`) or **`radiologist`** (`Radio@123`).
2. Navigate to **`/pacs`** (PACS & Archive Manager) — confirm **Orthanc Active (`ORTHANC_ACTIVE`)** shows `29` studies and **Orthanc Archive (`ORTHANC_ARCHIVE`)** shows `10` studies (`zlib` compressed).
3. Click **Move to Archive** on any `ACTIVE` study (you can also trigger this from the Explorer UI at `:8042/ui/app/`):
   - RIS locates the study on `orthanc-active`, invokes `POST /peers/archive/store` (`Synchronous: true`), verifies the destination study & instance count on `orthanc-archive`, deletes the local copy on `orthanc-active`, updates SQLite `pacs_tier = 'ARCHIVE'`, and writes a `PACS_VERIFIED_MOVE` entry in `audit_logs`.
   - Click **PersistentVision** / **OHIF** on the moved study to verify it now opens from `:8043`.
4. Click **Restore to Active** on any `ARCHIVE` study to execute the reverse Verified Move back to `orthanc-active` (`:8042`).
5. **RBAC check:** Sign in as `doctor` (`Doctor@123`) or `technologist` (`Tech@123`) — `/pacs` displays a read-only tier badge and `POST /api/pacs/transfer` enforces HTTP `403 Forbidden`.
