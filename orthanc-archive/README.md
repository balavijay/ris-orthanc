# Orthanc Archive PACS (`orthanc-archive`)

Long-term cold archive DICOM server (`ORTHANC_ARCHIVE`) running on **port 8043 (HTTP / DICOMweb / Web Viewers)** and **port 4243 (DICOM C-STORE / C-FIND / C-ECHO)** so it operates cleanly side-by-side with `orthanc-active` (`8042` / `4242`).

## Key Architecture & Configuration

- **Container Image:** `orthancteam/orthanc:latest` (`container_name: orthanc-archive`)
- **HTTP / REST / Web UI Port:** `8043` (mapped to container `8042`)
- **DICOM Port:** `4243` (mapped to container `4242`)
- **DICOM AE Title:** `ORTHANC_ARCHIVE`
- **Cold Archive Compression:** `"StorageCompression": true` in [config/orthanc.json](config/orthanc.json) enables zlib compression on stored DICOM instances for long-term archival efficiency.
- **Embedded SQLite Index:** Orthanc stores its local SQLite index database at `./orthanc-storage/index` (mounted inside the container at `/var/lib/orthanc/db`) alongside compressed DICOM files. No external PostgreSQL container is required.
- **Peer & Modality Federation:** Configured with `OrthancPeers["active"]` (`http://host.docker.internal:8042`) and `DicomModalities["ORTHANC_ACTIVE"]` (`host.docker.internal:4242`) plus hospital scanner AE titles (`DAL_MR_02`, `DAL_CT_ED1`, `PLN_US_01`, `FTW_CR_PORT2`, `DAL_MG_01`, `DAL_PT_01`, `PLN_MR_01`, `FTW_CT_02`) for Verified Move transfers between Active and Archive tiers.
- **Python Hooks ([scripts/orthanc_hooks.py](scripts/orthanc_hooks.py)):**
  - `OnStoredInstance`: logs `PatientID`, `AccessionNumber`, `Modality`, and `StudyInstanceUID`.
  - `OnStableStudy` (via `RegisterOnChangeCallback` on `STABLE_STUDY`): sends a non-blocking webhook (`POST`) to `RIS_WEBHOOK_URL` (`http://host.docker.internal:3000/api/pacs/webhook`) with `tier: "ARCHIVE"`.
  - `GET /ris-sync/study-status/<AccessionNumber>`: queries Orthanc's study index and returns availability, study metadata, and direct viewer URLs.

## Web Interfaces & Viewer URLs

| Interface | URL |
| :--- | :--- |
| **Orthanc Explorer 2 (Default UI)** | `http://localhost:8043/ui/app/` |
| **Stone Web Viewer** | `http://localhost:8043/stone-webviewer/index.html?study=<StudyInstanceUID>` |
| **OHIF Viewer** | `http://localhost:8043/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>` |
| **DICOMweb Root** | `http://localhost:8043/dicom-web/` |
| **Study Status Hook** | `http://localhost:8043/ris-sync/study-status/<AccessionNumber>` |

## User Credentials (`RegisteredUsers`)

All services share identical credential parity:

| Username | Password | Intended Persona / Service |
| :--- | :--- | :--- |
| `admin` | `Admin@123` | RIS / PACS Administrator |
| `radiologist` | `Radio@123` | Diagnostic Radiologist |
| `doctor` | `Doctor@123` | Ordering / Attending Physician |
| `technologist` | `Tech@123` | Imaging Technologist |
| `ris_service` | `RisSync@123` | RIS Backend & Orthanc Peer Sync |

## Running Standalone

1. Start the Orthanc Archive container:
   ```bash
   cd orthanc-archive
   docker compose up -d
   ```
2. Verify the container and plugins are healthy:
   ```bash
   curl -u ris_service:RisSync@123 http://localhost:8043/system
   ```
3. Open Orthanc Explorer 2 at `http://localhost:8043/ui/app/` and sign in with any account from the credentials table above.

## Seeding Synthetic Archive Studies

The Archive tier uses a deterministic split from `../radiology_orders_synthetic_data_2.xlsx` (sheet `Radiology_Orders_Data`):
- Filters rows where `Order_Status == 'Completed'` and `Result_Status == 'Final'`.
- Sorts ascending by `(Order_DateTime, Record_ID)`.
- The **earliest 10 Final studies** belong to `ARCHIVE` (default `--split archive`).

1. Install Python dependencies (optional for `--dry-run`, required for `--seed-studies`, `--seed-mwl`, `--echo`, and `--find-mwl`):
   ```bash
   pip install -r scripts/requirements.txt
   ```
2. Preview the deterministic split without a running Orthanc instance:
   ```bash
   python scripts/seed_synthetic_pacs.py --dry-run
   ```
3. Seed the 10 Archive multi-slice synthetic DICOM studies via STOW-RS (or add `--transport cstore` for C-STORE):
   ```bash
   python scripts/seed_synthetic_pacs.py --seed-studies
   ```

## Verification Commands

```bash
# Validate Docker Compose configuration
docker compose -f docker-compose.yml config

# Validate JSON configuration
python -c "import json; json.load(open('config/orthanc.json', encoding='utf-8'))"

# Syntax-check Python hooks and seeder
python -m py_compile scripts/orthanc_hooks.py scripts/seed_synthetic_pacs.py

# Test DICOM C-ECHO (requires running Orthanc Archive & pynetdicom)
python scripts/seed_synthetic_pacs.py --echo

# Query a seeded Archive study via the RIS sync hook
curl -u ris_service:RisSync@123 http://localhost:8043/ris-sync/study-status/ACC-20261210-034
```
