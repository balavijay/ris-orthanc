# RIS + Dual-Tier Orthanc PACS Federation (`ris-orthanc`)

A complete, locally runnable **Radiology Information System (RIS)** federated with two **Orthanc PACS** instances (**Active** hot tier + **Archive** cold tier), seeded deterministically from [`radiology_orders_synthetic_data_2.xlsx`](radiology_orders_synthetic_data_2.xlsx).

For full system diagrams, SQLite schema, Verified Move sequence, deterministic Excel split rules, and RBAC matrix, see [`ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Linked Projects Overview

| Project | Folder | Description | Documentation |
| :--- | :--- | :--- | :--- |
| **1. RIS Clinical Portal** | [`ris/`](ris/) | Next.js 15 App Router + TypeScript + Tailwind CSS + SQLite (`better-sqlite3` WAL) clinical RIS portal & PACS orchestrator | [`ris/README.md`](ris/README.md) |
| **2. Orthanc Active PACS** | [`orthanc-active/`](orthanc-active/) | Hot-tier uncompressed Orthanc PACS, Modality Worklist (`.wl`) server, Stone/OHIF viewers, and Python RIS sync hooks | [`orthanc-active/README.md`](orthanc-active/README.md) |
| **3. Orthanc Archive PACS** | [`orthanc-archive/`](orthanc-archive/) | Cold-tier zlib-compressed Orthanc PACS (`StorageCompression: true`), Peer federation, Stone/OHIF viewers, and Python hooks | [`orthanc-archive/README.md`](orthanc-archive/README.md) |

---

## Port & AE Title Summary

| Service | Container / Process | HTTP / Web Port | DICOM Port | DICOM AET | Key URLs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RIS Portal** | Next.js (`ris/`) | `3000` | — | — | `http://localhost:3000` |
| **Orthanc Active PACS** | `orthanc-active` | `8042` | `4242` | `ORTHANC_ACTIVE` | `http://localhost:8042/ui/app/` |
| **Orthanc Archive PACS** | `orthanc-archive` | `8043` | `4243` | `ORTHANC_ARCHIVE` | `http://localhost:8043/ui/app/` |

---

## Credential Parity Table

All 4 clinical personas work identically across the RIS Portal and both Orthanc servers (`RegisteredUsers`), while `ris_service` is used for server-to-server REST, MWL hooks, and Orthanc Peer transfers:

| Username | Password | Role / Purpose | Full Name (in RIS) |
| :--- | :--- | :--- | :--- |
| `admin` | `Admin@123` | `ADMIN` — RIS & PACS Administrator | Sarah Jenkins (`ADM-001`) |
| `radiologist` | `Radio@123` | `RADIOLOGIST` — Diagnostic Radiologist | Dr. Victor Sterling (`RAD-901`) |
| `doctor` | `Doctor@123` | `DOCTOR` — Ordering / Attending Physician | Dr. Aris Thorne (`PRV-4410`) |
| `technologist` | `Tech@123` | `TECHNOLOGIST` — Imaging Technologist | Alex Rivera, RT(R)(MR) (`TECH-802`) |
| `ris_service` | `RisSync@123` | Service Account — RIS ↔ Orthanc & Peer Sync (Orthanc only) | — |

---

## Windows PowerShell Note

> **Tip (Windows PowerShell Execution Policy):** If `npm` or `npx` is blocked by PowerShell script execution policy (`npm.ps1 cannot be loaded because running scripts is disabled on this system`), use **`npm.cmd`** and **`npx.cmd`** (e.g., `npm.cmd install`, `npm.cmd run dev`, `npx.cmd tsc --noEmit`).

---

## Step-by-Step: Run Everything Together

### 1. Start Both Orthanc PACS Servers (Root Compose)

From the repository root (`ris-orthanc/`):

```powershell
# Validate the root compose configuration (works even offline)
docker compose -f docker-compose.yml config

# Start both orthanc-active (:8042/:4242) and orthanc-archive (:8043/:4243) on ris-orthanc-net
docker compose up -d
```

Verify both servers are healthy:

```powershell
curl.exe -u ris_service:RisSync@123 http://localhost:8042/system
curl.exe -u ris_service:RisSync@123 http://localhost:8043/system
```

### 2. Initialize & Seed the RIS Database (`ris/`)

```powershell
cd ris
Copy-Item .env.example .env.local
npm.cmd install
npm.cmd run db:init
npm.cmd run db:seed
npm.cmd run db:crud-demo
```

Expected seeded counts in `ris/data/ris.db`:
- **4** users, **50** patients, **50** encounters
- **50** radiology orders: **10** `ARCHIVE`, **29** `ACTIVE`, **11** `NONE`
- **36** radiology reports (**31** `Final`, **5** `Preliminary`)

### 3. Start the RIS Portal

```powershell
# Inside ris/
npm.cmd run dev
```

Open **`http://localhost:3000`** (redirects to `/login` with 1-click quick-fill cards for `radiologist`, `doctor`, `technologist`, and `admin`).

### 4. Seed Both Orthanc PACS Servers & MWL Worklists

Install the Python seeder dependencies (once, in either PACS folder):

```powershell
python -m pip install -r orthanc-active/scripts/requirements.txt
```

Preview the deterministic split offline with `--dry-run` (verifies `10 ARCHIVE`, `29 ACTIVE`, `11 NONE`, `12 MWL`):

```powershell
python orthanc-active/scripts/seed_synthetic_pacs.py --dry-run
python orthanc-archive/scripts/seed_synthetic_pacs.py --dry-run --seed-mwl
```

Seed **Orthanc Active** (29 Active studies + 12 `.wl` Modality Worklist files) and **Orthanc Archive** (10 earliest `Final` studies):

```powershell
# Seed Orthanc Active (:8042 / :4242)
python orthanc-active/scripts/seed_synthetic_pacs.py --seed-mwl --seed-studies

# Seed Orthanc Archive (:8043 / :4243)
python orthanc-archive/scripts/seed_synthetic_pacs.py --seed-studies
```

Verify DICOM `C-ECHO` and Modality Worklist `C-FIND`:

```powershell
python orthanc-active/scripts/seed_synthetic_pacs.py --echo --find-mwl
python orthanc-archive/scripts/seed_synthetic_pacs.py --echo
```

---

## Running Each Project Standalone

Each project can also be started independently:

- **RIS Portal (`ris/`)**: Works even when both Orthanc servers are offline (`/pacs` and `/dashboard` show live offline status gracefully, and `POST /api/pacs/transfer` returns HTTP `503` without crashing):
  ```powershell
  cd ris
  npm.cmd run db:init
  npm.cmd run db:seed
  npm.cmd run dev
  ```
- **Orthanc Active only (`orthanc-active/`)**:
  ```powershell
  cd orthanc-active
  docker compose up -d
  ```
- **Orthanc Archive only (`orthanc-archive/`)**:
  ```powershell
  cd orthanc-archive
  docker compose up -d
  ```

---

## Launching Stone Web Viewer, OHIF & Orthanc Explorer 2

1. Sign into the RIS Portal at `http://localhost:3000` (e.g., `radiologist` / `Radio@123`).
2. Open **`/orders`**, **`/reports`**, or **`/pacs`**.
3. For any order with `pacs_tier` = `ACTIVE` or `ARCHIVE`, click **Stone** or **OHIF** (or **OE2** on `/pacs`).
   - **Active Stone Web Viewer:** `http://localhost:8042/stone-webviewer/index.html?study=<StudyInstanceUID>`
   - **Active OHIF Viewer:** `http://localhost:8042/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>`
   - **Archive Stone Web Viewer:** `http://localhost:8043/stone-webviewer/index.html?study=<StudyInstanceUID>`
   - **Archive OHIF Viewer:** `http://localhost:8043/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>`
   - Sign into Orthanc with any account from the Credential Parity Table above.

---

## Testing Verified Move (Active ↔ Archive)

With `ris/`, `orthanc-active`, and `orthanc-archive` all running and seeded:

1. Sign into the RIS Portal as **`admin`** (`Admin@123`) or **`radiologist`** (`Radio@123`).
2. Navigate to **`/pacs`** (PACS & Archive Manager) — verify both **Orthanc Active (`ORTHANC_ACTIVE`)** and **Orthanc Archive (`ORTHANC_ARCHIVE`)** show **Online**.
3. Pick an `ACTIVE` study (for example a `Completed` / `Final` exam) and click **Move to Archive**:
   - RIS locates the study on `orthanc-active`, executes `POST /peers/archive/store` (`Synchronous: true`), verifies the destination instance count on `orthanc-archive`, deletes the copy on `orthanc-active`, updates SQLite `pacs_tier = 'ARCHIVE'`, and logs `PACS_VERIFIED_MOVE` in `audit_logs`.
   - Click **Stone** / **OHIF** on the moved study to confirm it now launches from `:8043`.
4. Click **Restore to Active** on any `ARCHIVE` study to execute the reverse Verified Move back to `orthanc-active` (`:8042`).
5. **RBAC check:** Sign in as `doctor` (`Doctor@123`) or `technologist` (`Tech@123`) — `/pacs` displays a read-only indicator and `POST /api/pacs/transfer` enforces HTTP `403 Forbidden`.
