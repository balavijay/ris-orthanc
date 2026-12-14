# System Architecture — RIS + Dual-Tier Orthanc PACS Federation

This repository implements an end-to-end **Radiology Information System (RIS)** federated with two **pure-Python Orthanc-compatible PACS servers** (`orthanc-active` hot clinical tier + `orthanc-archive` zlib-compressed cold archive tier), running natively on Windows/Linux with **zero Docker dependency** and backed by synthetic clinical data from [radiology_orders_synthetic_data_2.xlsx](radiology_orders_synthetic_data_2.xlsx).

---

## 1. Three-Project Structure

| Project | Directory | Runtime & Stack | Role |
| :--- | :--- | :--- | :--- |
| **Project 1: RIS Portal** | [`ris/`](ris/) | Next.js 15 (App Router, TypeScript, Tailwind CSS) + SQLite (`better-sqlite3` WAL) on Node.js | Clinical worklists, 76-field order management, patient directory, structured reporting, RBAC, audit logging, and PACS orchestration |
| **Project 2: Orthanc Active PACS** | [`orthanc-active/`](orthanc-active/) | Pure Python (`orthanc_server.py` with `pynetdicom` + `pydicom` + `sqlite3` + `ThreadingHTTPServer`) | Hot-tier uncompressed (`StorageCompression: false`) DICOM server (`C-ECHO`/`C-STORE`/`C-FIND` MWL), REST/DICOMweb, `STABLE_STUDY` webhooks, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer |
| **Project 3: Orthanc Archive PACS** | [`orthanc-archive/`](orthanc-archive/) | Pure Python (`orthanc_server.py` with `pynetdicom` + `pydicom` + `sqlite3` + `zlib` + `ThreadingHTTPServer`) | Cold-tier compressed (`StorageCompression: true`) long-term DICOM archive, Peer federation with Active, `/login` cookie auth, Explorer UI & PersistentVision Web DICOM Viewer |

Root orchestration scripts [`start-all.ps1`](start-all.ps1) and [`stop-all.ps1`](stop-all.ps1) manage all 3 local processes together while each project remains independently runnable in its own terminal.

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

    RIS -->|"REST + Basic Auth (ris_service) -> :8042"| Active
    RIS -->|"REST + Basic Auth (ris_service) -> :8043"| Archive
    Active -->|"POST http://127.0.0.1:3006/api/pacs/webhook"| RIS
    Archive -->|"POST http://127.0.0.1:3006/api/pacs/webhook"| RIS

    Modality -->|"C-FIND MWL (:4242) / C-STORE or STOW-RS"| Active
    Active <-->|"OrthancPeers REST (:8042 <-> :8043) & DICOM (:4242 <-> :4243)"| Archive
```

### Network & Port Allocation

| Component | Process | HTTP / Web Port | DICOM Port | DICOM AE Title | Storage Compression |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RIS Portal** | Next.js (`ris/`) | `3006` | N/A | N/A | N/A (SQLite WAL) |
| **Orthanc Active** | `orthanc-active/scripts/orthanc_server.py` | `8042` | `4242` | `ORTHANC_ACTIVE` | `false` (raw `.dcm`) |
| **Orthanc Archive** | `orthanc-archive/scripts/orthanc_server.py` | `8043` | `4243` | `ORTHANC_ARCHIVE` | `true` (`.dcm.zlib` level 6) |

---

## 3. RIS SQLite Relational Schema (`ris/data/ris.db`)

The RIS database uses SQLite in WAL mode (`PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`) defined in [`ris/src/lib/schema.ts`](ris/src/lib/schema.ts) and preserves all 76 fields from `radiology_orders_synthetic_data_2.xlsx` across normalized clinical tables plus PACS tracking and audit tables.

```mermaid
erDiagram
    patients ||--o{ encounters : "has encounters"
    patients ||--o{ radiology_orders : "has orders"
    encounters ||--o{ radiology_orders : "contextualizes"
    radiology_orders ||--o{ radiology_reports : "interpreted by"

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
```

### Schema Summary & Indexes

1. **`users`**: Clinical staff and admin accounts (`ADMIN`, `DOCTOR`, `TECHNOLOGIST`, `RADIOLOGIST`) with `bcryptjs` hashes.
2. **`patients`** (50 seeded rows): Demographics, contact info, language/interpreter flags, emergency contact.
3. **`encounters`** (50 seeded rows): Facility (`DAL`, `PLN`, `FTW`), location, attending provider, payer, and authorization status.
4. **`radiology_orders`** (50 seeded rows): Clinical safety screening, placer/filler/accession identifiers, procedure metadata, MWL scheduling, DICOM execution, plus RIS↔PACS tracking (`pacs_tier` in `ACTIVE | ARCHIVE | NONE`, `pacs_instance_count`, `pacs_last_synced_at`).
5. **`radiology_reports`** (36 seeded rows): Structured diagnostic reports (`Draft`, `Preliminary`, `Final`), `critical_finding_flag`, and `signed_date_time`.
6. **`audit_logs`**: Tracks order creation, MWL sync, exam execution, report signing, `ORTHANC_WEBHOOK_STABLE_STUDY`, and `PACS_VERIFIED_MOVE`.

**Indexes:** `idx_orders_mrn`, `idx_orders_accession`, `idx_orders_modality`, `idx_orders_status`, `idx_orders_scheduled`, `idx_orders_pacs_tier`, `idx_encounters_mrn`, `idx_reports_record`, `idx_reports_accession`.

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

### Offline Resilience
- **If Orthanc Active is offline during RIS order creation/scheduling:** [`syncOrderToActiveMwl()`](ris/src/lib/pacs-client.ts#L180) returns `{ synced: false, offline: true }` without failing the SQLite transaction.
- **If RIS is offline when Orthanc stabilizes a study:** `PacsStore._fire_stable_webhook()` inside [`orthanc-active/scripts/orthanc_server.py`](orthanc-active/scripts/orthanc_server.py) and [`orthanc-archive/scripts/orthanc_server.py`](orthanc-archive/scripts/orthanc_server.py) catches request exceptions so DICOM ingestion never fails.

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

| Capability | `ADMIN` (`admin`) | `RADIOLOGIST` (`radiologist`) | `DOCTOR` (`doctor`) | `TECHNOLOGIST` (`technologist`) | `ris_service` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Sign in to RIS Portal (`/login`) | Yes | Yes | Yes | Yes | No |
| Sign in to Active & Archive `/login` UI or REST (`:8042` / `:8043`) | Yes | Yes | Yes | Yes | Yes |
| View Dashboard, Patients, Orders, PACS Health | Yes | Yes | Yes | Yes | REST only |
| Create / Cancel Radiology Orders & Register Patients | Yes | No | Yes | No | No |
| Update Insurance Authorizations / Encounters | Yes | No | Yes | No | No |
| Manage MWL Safety Screening & Exam Execution (`/worklist`) | Yes | No | No | Yes | No |
| Draft / Sign Radiology Reports & Flag Critical Findings | Yes | Yes | No | No | No |
| **Trigger Verified Move (`POST /api/pacs/transfer`)** | **Yes** | **Yes** | **No (`403`)** | **No (`403`)** | Peer API |
| Manage RIS Users (`/admin`, `GET/POST /api/users`) | Yes | No | No | No | No |
