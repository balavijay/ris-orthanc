# System Architecture — RIS + Dual-Tier Orthanc PACS Federation

This repository implements an end-to-end **Radiology Information System (RIS)** federated with a **two-tier Orthanc PACS** (`orthanc-active` hot clinical tier + `orthanc-archive` compressed cold archive tier), backed by synthetic clinical data from [radiology_orders_synthetic_data_2.xlsx](radiology_orders_synthetic_data_2.xlsx).

---

## 1. Three-Project Structure

| Project | Directory | Runtime & Stack | Role |
| :--- | :--- | :--- | :--- |
| **Project 1: RIS Portal** | [`ris/`](ris/) | Next.js 15 (App Router, TypeScript, Tailwind CSS) + SQLite (`better-sqlite3` WAL) on Node.js | Clinical worklists, 76-field order management, patient directory, structured reporting, RBAC, audit logging, and PACS orchestration |
| **Project 2: Orthanc Active PACS** | [`orthanc-active/`](orthanc-active/) | Docker (`orthancteam/orthanc:latest`) + Embedded SQLite Index + Python plugin (`orthanc_hooks.py`) | Hot-tier uncompressed (`StorageCompression: false`) DICOM store, Modality Worklist (MWL) `.wl` server, Stone/OHIF viewers, and `STABLE_STUDY` webhooks |
| **Project 3: Orthanc Archive PACS** | [`orthanc-archive/`](orthanc-archive/) | Docker (`orthancteam/orthanc:latest`) + Embedded SQLite Index + Python plugin (`orthanc_hooks.py`) | Cold-tier compressed (`StorageCompression: true`) long-term DICOM archive, Peer federation with Active, Stone/OHIF viewers, and `STABLE_STUDY` webhooks |

Root orchestration is handled by [`docker-compose.yml`](docker-compose.yml), which launches `orthanc-active` and `orthanc-archive` together on the shared `ris-orthanc-net` bridge network while keeping each PACS server runnable standalone via its own `docker-compose.yml`.

---

## 2. Overall System Topology & Ports

```mermaid
flowchart TD
    Browser["Clinician Browser (Chrome / Edge)"]
    Modality["Hospital Modalities (DAL_MR_02, DAL_CT_ED1, PLN_US_01, etc.)"]

    subgraph Host["Host Machine (Windows / Linux)"]
        RIS["RIS Portal (Next.js :3000)"]
        RISDB["SQLite DB (ris/data/ris.db)"]
        RIS --> RISDB
    end

    subgraph DockerNet["Docker Bridge Network (ris-orthanc-net)"]
        Active["Orthanc Active PACS (HTTP :8042 / DICOM :4242 / AET: ORTHANC_ACTIVE)"]
        Archive["Orthanc Archive PACS (HTTP :8043 / DICOM :4243 / AET: ORTHANC_ARCHIVE)"]
        ActiveDB["Active Storage + SQLite Index (orthanc-active/orthanc-storage)"]
        ArchiveDB["Archive Compressed Storage + SQLite Index (orthanc-archive/orthanc-storage)"]
        MWLDir["Active MWL Folder (.wl files in orthanc-active/worklists)"]
        Active --> ActiveDB
        Active --> MWLDir
        Archive --> ArchiveDB
    end

    Browser -->|"HTTP + Cookie (ris_session)"| RIS
    Browser -->|"Stone / OHIF / Explorer 2 (:8042)"| Active
    Browser -->|"Stone / OHIF / Explorer 2 (:8043)"| Archive

    RIS -->|"REST + Basic Auth (ris_service) -> :8042"| Active
    RIS -->|"REST + Basic Auth (ris_service) -> :8043"| Archive
    Active -->|"POST /api/pacs/webhook (host.docker.internal:3000)"| RIS
    Archive -->|"POST /api/pacs/webhook (host.docker.internal:3000)"| RIS

    Modality -->|"C-FIND MWL (:4242) / C-STORE or STOW-RS"| Active
    Active <-->|"OrthancPeers REST (:8042 <-> :8043) & DICOM (:4242 <-> :4243)"| Archive
```

### Network & Port Allocation

| Component | Container / Process | HTTP / Web Port | DICOM Port | DICOM AE Title | Storage Compression |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RIS Portal** | Next.js (`ris/`) | `3000` | N/A | N/A | N/A (SQLite WAL) |
| **Orthanc Active** | `orthanc-active` | `8042` (`-> 8042`) | `4242` (`-> 4242`) | `ORTHANC_ACTIVE` | `false` (uncompressed) |
| **Orthanc Archive** | `orthanc-archive` | `8043` (`-> 8042`) | `4243` (`-> 4242`) | `ORTHANC_ARCHIVE` | `true` (zlib compressed) |

Both Orthanc containers configure `extra_hosts: ["host.docker.internal:host-gateway"]` so container-to-host webhooks reach `http://host.docker.internal:3000/api/pacs/webhook` and peer calls reach `http://host.docker.internal:8043` (`archive`) and `http://host.docker.internal:8042` (`active`).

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
4. **`radiology_orders`** (50 seeded rows): Clinical safety screening (allergies, contrast reaction history, pregnancy status, accessibility, transport), placer/filler/accession identifiers, procedure metadata, MWL scheduling (`scheduled_station_ae_title`, `scheduled_procedure_step_id`), DICOM execution (`study_instance_uid`, `technologist_id`), plus RIS↔PACS tracking (`pacs_tier` in `ACTIVE | ARCHIVE | NONE`, `pacs_instance_count`, `pacs_last_synced_at`).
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
    MWLPush["POST http://localhost:8042/ris-sync/worklist (Basic Auth: ris_service)"]
    CreateDicom["Orthanc Active Python Hook calls /tools/create-dicom"]
    WLFile["Write /var/lib/orthanc/worklists/{AccessionNumber}.wl"]
    Scanner["Imaging Modality queries MWL via C-FIND (:4242)"]
    Tech["Technologist runs exam in RIS (/worklist -> Start / Complete Exam)"]
    CStore["Modality sends DICOM instances via C-STORE or STOW-RS"]
    OnStable["Orthanc Active OnStableStudy fires on STABLE_STUDY"]
    Webhook["POST http://host.docker.internal:3000/api/pacs/webhook"]
    UpdateDB["RIS updates pacs_tier=ACTIVE, pacs_instance_count, study_instance_uid, audit_logs"]
    Viewers["Clinician opens Stone Web Viewer or OHIF from /orders, /reports, or /pacs"]

    Doctor --> OrdersAPI
    OrdersAPI --> SQLiteOrder
    OrdersAPI -->|"Non-blocking sync"| MWLPush
    MWLPush --> CreateDicom
    CreateDicom --> WLFile
    WLFile --> Scanner
    Tech --> CStore
    Scanner --> CStore
    CStore --> OnStable
    OnStable -->|"Non-blocking (timeout 3s)"| Webhook
    Webhook --> UpdateDB
    UpdateDB --> Viewers
```

### Offline Resilience
- **If Orthanc Active is offline during RIS order creation/scheduling:** [`syncOrderToActiveMwl()`](ris/src/lib/pacs-client.ts#L180) returns `{ synced: false, offline: true }` without failing the SQLite transaction, and surfaces an informational sync status in the UI.
- **If RIS is offline when Orthanc stabilizes a study:** Both [`orthanc-active/scripts/orthanc_hooks.py`](orthanc-active/scripts/orthanc_hooks.py#L92) and [`orthanc-archive/scripts/orthanc_hooks.py`](orthanc-archive/scripts/orthanc_hooks.py#L86) wrap `urllib.request.urlopen(..., timeout=3)` in `try/except` so Orthanc never crashes or rejects DICOM ingestion.

---

## 5. Verified Move Sequence (Active ↔ Archive)

Verified Move is implemented in [`verifiedMoveStudy()`](ris/src/lib/pacs-client.ts#L449) and exposed via [`POST /api/pacs/transfer`](ris/src/app/api/pacs/transfer/route.ts) (`ADMIN` and `RADIOLOGIST` only). Both directions (`ACTIVE -> ARCHIVE` and `ARCHIVE -> ACTIVE`) use the same zero-data-loss verification pipeline:

```mermaid
sequenceDiagram
    actor User as "Admin / Radiologist"
    participant RIS as "RIS API (/api/pacs/transfer)"
    participant Src as "Source Orthanc (Active :8042 or Archive :8043)"
    participant Dst as "Target Orthanc (Archive :8043 or Active :8042)"
    participant DB as "RIS SQLite (ris.db)"

    User->>RIS: "POST /api/pacs/transfer { record_id, target_tier }"
    RIS->>RIS: "Verify role in (ADMIN, RADIOLOGIST) & check health of both Orthanc servers"
    alt Either Orthanc is offline
        RIS-->>User: "HTTP 503 PACS_OFFLINE (no changes made)"
    else Both Orthanc servers online
        RIS->>Src: "POST /tools/find (StudyInstanceUID or AccessionNumber) + GET /studies/{id}/instances"
        Src-->>RIS: "sourceStudyId + sourceInstanceCount"
        RIS->>Src: "POST /peers/{archive|active}/store { Resources: [sourceStudyId], Synchronous: true }"
        Src->>Dst: "Orthanc Peer DICOM transfer over HTTP"
        Dst-->>Src: "Transfer complete"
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
            RIS-->>User: "HTTP 200 { ok: true, order, transfer, viewer_urls }"
        end
    end
```

---

## 6. Deterministic Excel Pre-Split Specification

All three projects (`ris/scripts/seed-from-xlsx.ts`, `orthanc-active/scripts/seed_synthetic_pacs.py`, `orthanc-archive/scripts/seed_synthetic_pacs.py`) implement the exact same deterministic partition over [`radiology_orders_synthetic_data_2.xlsx`](radiology_orders_synthetic_data_2.xlsx) (sheet `Radiology_Orders_Data`, 50 orders, 76 columns):

1. **Filter completed & finalized studies:** Select rows where `Order_Status == 'Completed'` **and** `Result_Status == 'Final'` (31 rows total).
2. **Deterministic sort:** Sort those rows ascending by `(Number(Order_DateTime) || 0, Record_ID)`.
3. **Archive Tier (`ARCHIVE` = 10 studies):** The **earliest 10** sorted `Completed` + `Final` orders are assigned `pacs_tier = 'ARCHIVE'` and seeded into `orthanc-archive` (`:8043` / `:4243`).
4. **Active Tier (`ACTIVE` = 29 studies):** All remaining orders where `Order_Status` is `'Completed'` or `'In Progress'` (21 remaining `Completed` + `Final`, 5 `Completed` + `Preliminary`, and 3 `In Progress` + `Pending`) are assigned `pacs_tier = 'ACTIVE'` and seeded into `orthanc-active` (`:8042` / `:4242`).
5. **No Study Stored (`NONE` = 11 orders):** The remaining 11 orders (`9` `Scheduled` + `2` `Cancelled`) have `pacs_tier = 'NONE'` and `pacs_instance_count = 0`.
6. **Modality Worklist (`MWL` = 12 orders):** Orders with `Order_Status` in `('Scheduled', 'In Progress')` (`9 Scheduled + 3 In Progress = 12`) are generated as `.wl` DICOM worklist files in `orthanc-active/worklists/`.

---

## 7. Security, Credential Parity & RBAC Matrix

### Credential Parity Across RIS & Both Orthanc Servers

| Username | Password | RIS Role | Orthanc `RegisteredUsers` | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `admin` | `Admin@123` | `ADMIN` | Yes | Full RIS/PACS administration, user & encounter management, Verified Move |
| `radiologist` | `Radio@123` | `RADIOLOGIST` | Yes | Diagnostic reading queue, report creation/signing, critical findings, Verified Move |
| `doctor` | `Doctor@123` | `DOCTOR` | Yes | Patient registration, order entry/cancellation, longitudinal record & viewer access |
| `technologist` | `Tech@123` | `TECHNOLOGIST` | Yes | Modality Worklist execution (`START`/`COMPLETE`), patient safety screening |
| `ris_service` | `RisSync@123` | N/A (Service Account) | Yes | Server-to-server Basic Auth for RIS↔Orthanc REST, MWL hooks, and `OrthancPeers` |

### RIS Role-Based Access Control (RBAC) Matrix

RIS authentication uses `jose` HS256 JWTs stored in the `HttpOnly` cookie `ris_session` (24-hour expiration) enforced by `requireAuth()` in [`ris/src/lib/auth.ts`](ris/src/lib/auth.ts).

| Capability / API Route | `ADMIN` | `RADIOLOGIST` | `DOCTOR` | `TECHNOLOGIST` |
| :--- | :---: | :---: | :---: | :---: |
| View Dashboard, Patients, Orders, Worklist, Reports, PACS Studies, Audit Logs (`GET`) | Yes | Yes | Yes | Yes |
| Register Patient (`POST /api/patients`) | Yes | No (`403`) | Yes | No (`403`) |
| Update Patient Safety / Demographics (`PATCH /api/patients/[mrn]`) | Yes | No (`403`) | Yes | Yes |
| Create / Cancel Orders (`POST /api/orders`, `DELETE /api/orders/[recordId]`) | Yes | No (`403`) | Yes | No (`403`) |
| Update Order (`PATCH /api/orders/[recordId]`) | Yes | Yes | Yes | Yes |
| Execute Exam / Screening (`PATCH /api/worklist/[recordId]`) | Yes | No (`403`) | No (`403`) | Yes |
| Create / Sign Radiology Reports (`POST /api/reports`, `PATCH /api/reports/[reportId]`) | Yes | Yes | No (`403`) | No (`403`) |
| Verified Move Active ↔ Archive (`POST /api/pacs/transfer`) | Yes | Yes | No (`403`) | No (`403`) |
| Manage Users & Encounters (`GET/POST /api/users`, `GET/PATCH /api/encounters`) | Yes | No (`403`) | Encounters only | No (`403`) |
| Orthanc Webhook (`POST /api/pacs/webhook`) | Unauthenticated internal callback from Orthanc `OnStableStudy` |
