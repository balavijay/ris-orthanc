# Project 3 — Orthanc Archive PACS (`orthanc-archive/`)

Cold-tier **pure-Python Orthanc-compatible Archive PACS server** (no Docker required) using embedded SQLite (`./orthanc-storage/index.sqlite3`), `zlib`-compressed DICOM storage (`StorageCompression: true`), real DICOM TCP listener (`C-ECHO`, `C-STORE`, `C-FIND`), Orthanc REST & DICOMweb APIs, `STABLE_STUDY` webhooks to the RIS Portal, `/login` cookie authentication, and a built-in Explorer UI + **PersistentVision** Web DICOM Viewer.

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
| **Login & Cookie Session** | `http://localhost:8043/login` | Browser sign-in page issuing an `HttpOnly` `orthanc_session` cookie (`POST /auth/login`, `GET /auth/me`, `POST /auth/logout`); unauthenticated browser pages redirect to `/login?next=...` |
| **PACS Explorer UI** | `http://localhost:8043/ui/app/` | Browse archived studies, view zlib compression ratio, launch PersistentVision or OHIF, or restore studies to Active |
| **PersistentVision Viewer** | `http://localhost:8043/persistent-vision/index.html?study=<StudyInstanceUID>` | Full Web DICOM Viewer (`"PersistentVision": {"Enable": true}`) with W/L presets, Pan/Zoom/Scroll, Cine, Length/Angle/ROI measurements, multi-viewport layouts, DICOM tags, AI Insights, and Explorer/RIS/Sign Out links |
| **OHIF Canvas Viewer** | `http://localhost:8043/ohif/viewer?StudyInstanceUIDs=<StudyInstanceUID>` | Secondary Canvas DICOM slice viewer route |
| **DICOMweb Root** | `http://localhost:8043/dicom-web` | Supports `STOW-RS` (`POST /dicom-web/studies`) and `QIDO-RS` (`GET /dicom-web/studies`) |
| **RIS Study Status** | `GET http://localhost:8043/ris-sync/study-status/<AccessionNumber>` | Returns availability, slice count, and `:8043` `persistentViewerUrl` / `ohifViewerUrl` / `explorerUrl` links |

---

## Configured Users & Viewer Config (`config/orthanc.json`)

Viewer integration is enabled via `"PersistentVision": { "Enable": true }`. Browser routes (`/ui/app/`, `/persistent-vision/...`, `/ohif/...`) use `/login` cookie authentication (`orthanc_session`), while REST and DICOMweb endpoints also accept HTTP Basic Auth:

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
3. **Inspect archived studies in the browser:** Open `http://localhost:8043/ui/app/` (which redirects to `http://localhost:8043/login?next=...`), sign in with `admin` / `Admin@123` (or `radiologist` / `Radio@123`), and click **PersistentVision** on any archived study.
