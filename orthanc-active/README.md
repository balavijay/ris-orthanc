# Orthanc Active PACS (`orthanc-active`)

Standalone **Active / Hot-Tier Orthanc PACS** server configured for fast uncompressed clinical reading, Modality Worklist (MWL) broadcasting, Stone Web Viewer & OHIF zero-footprint viewing, and bidirectional RIS synchronization.

---

## Connection & Service Summary

| Setting | Value |
| :--- | :--- |
| **Container Name** | `orthanc-active` |
| **Image** | `orthancteam/orthanc:latest` |
| **DICOM AET** | `ORTHANC_ACTIVE` |
| **DICOM Port** | `4242` |
| **HTTP / UI / DICOMweb Port** | `8042` |
| **Storage Compression** | `false` (uncompressed hot-tier reading) |
| **Archive Peer (`OrthancPeers`)** | `archive` -> `http://host.docker.internal:8043` |
| **Archive DICOM Modality** | `ORTHANC_ARCHIVE` -> `host.docker.internal:4243` |
| **RIS Webhook Target** | `http://host.docker.internal:3000/api/pacs/webhook` |

> **Embedded SQLite Database Note:** Orthanc stores its internal DICOM index and metadata in an embedded SQLite database inside `./orthanc-storage/index` (mapped to `/var/lib/orthanc/db` inside the container) alongside the DICOM files—no external PostgreSQL server is required.

---

## Viewer & API URLs

| Interface | URL |
| :--- | :--- |
| **Orthanc Explorer 2 (Default UI)** | `http://localhost:8042/ui/app/` |
| **Stone Web Viewer** | `http://localhost:8042/stone-webviewer/index.html?study=<StudyInstanceUID>` |
| **OHIF Viewer** | `http://localhost:8042/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>` |
| **DICOMweb Root (STOW / QIDO / WADO)** | `http://localhost:8042/dicom-web/` |
| **RIS Study Status Hook** | `http://localhost:8042/ris-sync/study-status/<AccessionNumber>` |
| **RIS Worklist Push Hook** | `http://localhost:8042/ris-sync/worklist` (`POST` / `DELETE /<AccessionNumber>`) |

---

## Credentials Table (`RegisteredUsers`)

All 5 accounts match the credential parity matrix across the RIS and Archive PACS:

| Username | Password | Intended Role |
| :--- | :--- | :--- |
| `admin` | `Admin@123` | System / PACS Administrator |
| `radiologist` | `Radio@123` | Diagnostic Radiologist |
| `doctor` | `Doctor@123` | Referring / Attending Physician |
| `technologist` | `Tech@123` | Imaging Technologist |
| `ris_service` | `RisSync@123` | RIS-to-PACS & Peer-to-Peer Sync Service |

---

## Quick Start (Standalone)

### 1. Start Orthanc Active
```powershell
cd orthanc-active
docker compose up -d
docker compose logs -f orthanc-active
```

Verify the compose configuration offline at any time:
```powershell
docker compose -f docker-compose.yml config
```

### 2. Install Python Seeder Dependencies
```powershell
python -m pip install -r scripts/requirements.txt
```

### 3. Dry-Run Split Verification (Works Offline)
Preview the deterministic split (`10 ARCHIVE`, `29 ACTIVE`, `12 MWL` from `../radiology_orders_synthetic_data_2.xlsx`) without a running Orthanc container:
```powershell
python scripts/seed_synthetic_pacs.py --dry-run
```

### 4. Seed MWL Worklists & Active Studies
```powershell
# Generate .wl Modality Worklist files in ./worklists/ (12 Scheduled / In Progress orders)
python scripts/seed_synthetic_pacs.py --seed-mwl

# Seed the 29 Active studies via STOW-RS (default --split active)
python scripts/seed_synthetic_pacs.py --seed-studies
```

Optional split flags:
- `--split active` (default): seeds the 29 Active-tier studies.
- `--split archive`: seeds only the 10 earliest `Completed` + `Final` studies.
- `--split all`: seeds all 39 `Completed` + `In Progress` studies.
- `--transport cstore`: uploads via DICOM `C-STORE` instead of `STOW-RS`.

---

## Verification Commands

```powershell
# 1. Verify DICOM C-ECHO to ORTHANC_ACTIVE on port 4242
python scripts/seed_synthetic_pacs.py --echo

# 2. Query Modality Worklist (C-FIND)
python scripts/seed_synthetic_pacs.py --find-mwl

# 3. Query Orthanc REST API / RIS study-status hook
curl.exe -u ris_service:RisSync@123 http://localhost:8042/system
curl.exe -u ris_service:RisSync@123 http://localhost:8042/ris-sync/study-status/ACC-20261210-001
```
