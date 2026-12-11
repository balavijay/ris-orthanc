# Project 3 — Orthanc Archive PACS (`orthanc-archive/`)

Cold-tier **pure-Python Orthanc-compatible Archive PACS server** (no Docker required) using embedded SQLite (`./orthanc-storage/index.sqlite3`), `zlib`-compressed DICOM storage (`StorageCompression: true`), real DICOM TCP listener (`C-ECHO`, `C-STORE`, `C-FIND`), Orthanc REST & DICOMweb APIs, `STABLE_STUDY` webhooks to the RIS Portal, and a built-in Explorer UI + interactive HTML5 Canvas DICOM Slice Viewer.

---

## Quick Start (No Docker Required)

1. **Install Python dependencies (once):**
   ```powershell
   python -m pip install -r orthanc-archive/scripts/requirements.txt
   ```
2. **Start Orthanc Archive (`HTTP :8043`, `DICOM :4243`, AET `ORTHANC_ARCHIVE`):**
   ```powershell
   python orthanc-archive/scripts/orthanc_server.py
   ```
3. **Seed the 10 earliest `Final` studies into Orthanc Archive:**
   ```powershell
   python orthanc-archive/scripts/seed_synthetic_pacs.py --seed-studies
   ```
4. **Verify DICOM `C-ECHO`:**
   ```powershell
   python orthanc-archive/scripts/seed_synthetic_pacs.py --echo
   ```

> **Persistence & Compression:** Orthanc Archive's embedded SQLite index (`orthanc-archive/orthanc-storage/index.sqlite3`) and `zlib`-compressed `.dcm.zlib` instances persist across restarts. Check `/statistics` or the Explorer UI KPI strip to view raw vs compressed disk savings.

---

## Web UI & Endpoints

| Endpoint | URL / Path | Description |
| :--- | :--- | :--- |
| **PACS Explorer UI** | `http://localhost:8043/ui/app/` | Browse archived studies, view zlib compression ratio, launch viewer, or restore studies to Active |
| **Stone Canvas Viewer** | `http://localhost:8043/stone-webviewer/index.html?study=<StudyInstanceUID>` | Interactive dark-room slice viewer (scroll, cine, W/L presets, invert, zoom, DICOM tags) |
| **OHIF Canvas Viewer** | `http://localhost:8043/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>` | Alias route to the Canvas DICOM slice viewer |
| **DICOMweb Root** | `http://localhost:8043/dicom-web` | Supports `STOW-RS` (`POST /dicom-web/studies`) and `QIDO-RS` (`GET /dicom-web/studies`) |
| **RIS Study Status** | `GET http://localhost:8043/ris-sync/study-status/<AccessionNumber>` | Returns availability, slice count, and `:8043` viewer URLs |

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
   python orthanc-archive/scripts/seed_synthetic_pacs.py --dry-run
   ```
2. **Test REST `/system`, `/statistics`, and `/ris-sync/study-status/{accession}`:**
   ```powershell
   curl.exe -u ris_service:RisSync@123 http://localhost:8043/system
   curl.exe -u ris_service:RisSync@123 http://localhost:8043/statistics
   curl.exe -u ris_service:RisSync@123 http://localhost:8043/ris-sync/study-status/ACC-20261210-034
   ```
3. **Inspect archived studies in the browser:** Open `http://localhost:8043/ui/app/`, sign in with `admin` / `Admin@123`, and click **Stone Viewer** on any archived study.
