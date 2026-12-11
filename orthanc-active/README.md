# Project 2 — Orthanc Active PACS (`orthanc-active/`)

Hot-tier **pure-Python Orthanc-compatible PACS server** (no Docker required) using embedded SQLite (`./orthanc-storage/index.sqlite3`), uncompressed DICOM storage (`StorageCompression: false`), real DICOM TCP listener (`C-ECHO`, `C-STORE`, `C-FIND` MWL), Orthanc REST & DICOMweb APIs, `STABLE_STUDY` webhooks to the RIS Portal, and a built-in Explorer UI + interactive HTML5 Canvas DICOM Slice Viewer.

---

## Quick Start (No Docker Required)

1. **Install Python dependencies (once):**
   ```powershell
   python -m pip install -r orthanc-active/scripts/requirements.txt
   ```
2. **Start Orthanc Active (`HTTP :8042`, `DICOM :4242`, AET `ORTHANC_ACTIVE`):**
   ```powershell
   python orthanc-active/scripts/orthanc_server.py
   ```
3. **Seed synthetic Active studies (29 studies) & Modality Worklist `.wl` files (12 entries):**
   ```powershell
   python orthanc-active/scripts/seed_synthetic_pacs.py --seed-studies --seed-mwl
   ```
4. **Verify DICOM networking & MWL (`C-ECHO` + `C-FIND`):**
   ```powershell
   python orthanc-active/scripts/seed_synthetic_pacs.py --echo --find-mwl
   ```

> **Persistence:** Orthanc Active's embedded SQLite index (`orthanc-active/orthanc-storage/index.sqlite3`) and stored `.dcm` files persist across restarts.

---

## Web UI & Endpoints

| Endpoint | URL / Path | Description |
| :--- | :--- | :--- |
| **PACS Explorer UI** | `http://localhost:8042/ui/app/` | Browse studies, inspect storage stats, launch viewer, trigger Peer move to Archive, inspect `.wl` MWL queue |
| **Stone Canvas Viewer** | `http://localhost:8042/stone-webviewer/index.html?study=<StudyInstanceUID>` | Interactive dark-room slice viewer (scroll, cine, W/L presets, invert, zoom, DICOM tags) |
| **OHIF Canvas Viewer** | `http://localhost:8042/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>` | Alias route to the Canvas DICOM slice viewer |
| **DICOMweb Root** | `http://localhost:8042/dicom-web` | Supports `STOW-RS` (`POST /dicom-web/studies`) and `QIDO-RS` (`GET /dicom-web/studies`) |
| **RIS Study Status** | `GET http://localhost:8042/ris-sync/study-status/<AccessionNumber>` | Returns availability, slice count, and direct viewer URLs |
| **RIS MWL Sync** | `POST http://localhost:8042/ris-sync/worklist` | Generates `.wl` DICOM worklist file in `orthanc-active/worklists/` |

---

## Configured Users (`config/orthanc.json`)

| Username | Password | Role / Purpose |
| :--- | :--- | :--- |
| `admin` | `Admin@123` | Full PACS & RIS administrator |
| `radiologist` | `Radio@123` | Diagnostic radiologist |
| `doctor` | `Doctor@123` | Ordering / referring physician |
| `technologist` | `Tech@123` | Imaging technologist |
| `ris_service` | `RisSync@123` | Service account for RIS ↔ PACS & Peer transfers |

---

## Verification Guide

1. **Dry-run Excel split inspection (offline):**
   ```powershell
   python orthanc-active/scripts/seed_synthetic_pacs.py --dry-run
   ```
2. **Test REST `/system` and `/ris-sync/study-status/{accession}`:**
   ```powershell
   curl.exe -u ris_service:RisSync@123 http://localhost:8042/system
   curl.exe -u ris_service:RisSync@123 http://localhost:8042/ris-sync/study-status/ACC-20261210-001
   ```
3. **Inspect seeded studies in the browser:** Open `http://localhost:8042/ui/app/`, sign in with `admin` / `Admin@123` (or `radiologist` / `Radio@123`), and click **Stone Viewer** on any study.
