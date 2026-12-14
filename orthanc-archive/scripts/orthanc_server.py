#!/usr/bin/env python3
"""Pure-Python Orthanc-Compatible PACS Server (DICOM TCP + HTTP REST + DICOMweb + Explorer & Canvas Viewer).

Reads configuration from `../config/orthanc.json` relative to this script so the
exact same server implementation runs cleanly for both Orthanc Active (8042/4242)
and Orthanc Archive (8043/4243) with zero Docker dependency.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import hmac
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import re
import signal
import sqlite3
import sys
import threading
import time
import urllib.parse
import zlib

import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import ExplicitVRLittleEndian, generate_uid
from pynetdicom import AE, AllStoragePresentationContexts, VerificationPresentationContexts, evt
from pynetdicom.sop_class import ModalityWorklistInformationFind
import requests


PROJECT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = PROJECT_DIR / "config" / "orthanc.json"
PERSISTENT_VISION_PATH = PROJECT_DIR / "viewer" / "persistent_vision.html"


def load_config() -> dict:
    with CONFIG_PATH.open("r", encoding="utf-8") as fh:
        cfg = json.load(fh)
    return cfg


def load_persistent_vision_html() -> str:
    return PERSISTENT_VISION_PATH.read_text(encoding="utf-8")


def resolve_project_path(raw_path: str, default_rel: str) -> Path:
    val = (raw_path or default_rel).strip()
    p = Path(val)
    if p.is_absolute():
        return p
    return (PROJECT_DIR / p).resolve()


def orthanc_id_for(uid: str) -> str:
    return hashlib.sha1(uid.encode("utf-8")).hexdigest()


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _safe_str(val, default: str = "") -> str:
    if val is None:
        return default
    return str(val).strip()


def _safe_int(val, default: int = 0) -> int:
    try:
        if val is None or val == "":
            return default
        if isinstance(val, (list, tuple)):
            val = val[0]
        return int(float(str(val)))
    except (TypeError, ValueError):
        return default


def _safe_float(val, default: float = 0.0) -> float:
    try:
        if val is None or val == "":
            return default
        if isinstance(val, (list, tuple)):
            val = val[0]
        return float(str(val))
    except (TypeError, ValueError):
        return default


def _dicom_wildcard_match(pattern: str, value: str) -> bool:
    pat = (pattern or "").strip()
    if not pat or pat == "*":
        return True
    val = (value or "").strip()
    if "-" in pat and len(pat) in (9, 17) and pat.replace("-", "").isdigit():
        start, end = pat.split("-", 1)
        if start and val < start:
            return False
        if end and val > end:
            return False
        return True
    regex = "^" + re.escape(pat).replace(r"\*", ".*").replace(r"\?", ".") + "$"
    return re.match(regex, val, flags=re.IGNORECASE) is not None


def _deterministic_uid_from_bytes(raw_bytes: bytes, salt: str) -> str:
    digest = hashlib.sha256(salt.encode("utf-8") + raw_bytes).digest()
    val = int.from_bytes(digest[:16], "big")
    return f"2.25.{val}"


def _validate_is_dicom(raw_bytes: bytes, ds: pydicom.Dataset) -> None:
    if len(raw_bytes) >= 132 and raw_bytes[128:132] == b"DICM":
        return
    core_tags = (
        "SOPClassUID",
        "SOPInstanceUID",
        "StudyInstanceUID",
        "Modality",
        "PixelData",
        "Rows",
        "Columns",
    )
    if any(hasattr(ds, tag) for tag in core_tags):
        return
    raise ValueError("File is not a valid DICOM (.dcm) dataset")


class PacsStore:
    """Thread-safe SQLite index + filesystem DICOM storage (optionally zlib compressed)."""

    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.name = cfg.get("Name", "Orthanc PACS")
        self.tier = cfg.get("PacsTier", "ACTIVE")
        self.dicom_aet = cfg.get("DicomAet", "ORTHANC_ACTIVE")
        self.dicom_port = int(cfg.get("DicomPort", 4242))
        self.http_port = int(cfg.get("HttpPort", 8042))
        self.storage_compression = bool(cfg.get("StorageCompression", False))
        self.registered_users: dict[str, str] = dict(cfg.get("RegisteredUsers", {}))
        self.orthanc_peers: dict[str, dict] = dict(cfg.get("OrthancPeers", {}))
        self.webhook_url = cfg.get("RisWebhookUrl", "http://127.0.0.1:3006/api/pacs/webhook")
        raw_webhook = (self.webhook_url or "").strip().rstrip("/")
        if raw_webhook.endswith("/api/pacs/webhook"):
            self.ris_base_url = raw_webhook[: -len("/api/pacs/webhook")] or "http://127.0.0.1:3006"
        elif raw_webhook:
            parsed_wh = urllib.parse.urlparse(raw_webhook)
            self.ris_base_url = (
                f"{parsed_wh.scheme}://{parsed_wh.netloc}"
                if parsed_wh.scheme and parsed_wh.netloc
                else "http://127.0.0.1:3006"
            )
        else:
            self.ris_base_url = "http://127.0.0.1:3006"
        self.ris_service_auth = ("ris_service", self.registered_users.get("ris_service", "RisSync@123"))

        self.storage_dir = resolve_project_path(cfg.get("StorageDirectory", "./orthanc-storage"), "./orthanc-storage")
        self.index_dir = resolve_project_path(cfg.get("IndexDirectory", "./orthanc-storage"), "./orthanc-storage")
        wl_cfg = cfg.get("Worklists", {}) or {}
        self.worklist_dir = resolve_project_path(wl_cfg.get("Database", "./worklists"), "./worklists")

        self.files_dir = self.storage_dir / "files"
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        self.index_dir.mkdir(parents=True, exist_ok=True)
        self.files_dir.mkdir(parents=True, exist_ok=True)
        self.worklist_dir.mkdir(parents=True, exist_ok=True)

        self.db_path = self.index_dir / "index.sqlite3"
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        with self.lock:
            self.conn.execute("PRAGMA journal_mode=WAL;")
            self.conn.execute("PRAGMA foreign_keys=ON;")
            self._init_schema()

        self._webhook_timers: dict[str, threading.Timer] = {}
        self._timer_lock = threading.Lock()
        seed_material = "|".join(
            [self.dicom_aet, self.tier]
            + [f"{u}:{p}" for u, p in sorted(self.registered_users.items())]
        )
        self._session_secret = hashlib.sha256(seed_material.encode("utf-8")).digest()

    def create_session_token(self, username: str, ttl_seconds: int = 86400) -> str:
        payload = {"u": username, "exp": int(time.time()) + ttl_seconds}
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
        sig = hmac.new(self._session_secret, b64.encode("ascii"), hashlib.sha256).hexdigest()
        return f"{b64}.{sig}"

    def verify_session_token(self, token: str) -> str | None:
        if not token or "." not in token:
            return None
        try:
            b64, sig = token.split(".", 1)
            expected = hmac.new(
                self._session_secret, b64.encode("ascii"), hashlib.sha256
            ).hexdigest()
            if not hmac.compare_digest(sig, expected):
                return None
            padded = b64 + "=" * (-len(b64) % 4)
            payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
            if int(payload.get("exp", 0)) < int(time.time()):
                return None
            username = str(payload.get("u") or "")
            if username and username in self.registered_users:
                return username
        except Exception:
            return None
        return None

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS studies (
                orthanc_id TEXT PRIMARY KEY,
                study_instance_uid TEXT UNIQUE NOT NULL,
                patient_id TEXT,
                patient_name TEXT,
                patient_birth_date TEXT,
                patient_sex TEXT,
                accession_number TEXT,
                study_date TEXT,
                study_time TEXT,
                study_description TEXT,
                modalities TEXT,
                last_update TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS instances (
                orthanc_id TEXT PRIMARY KEY,
                study_id TEXT NOT NULL REFERENCES studies(orthanc_id) ON DELETE CASCADE,
                series_instance_uid TEXT NOT NULL,
                series_id TEXT NOT NULL,
                sop_instance_uid TEXT UNIQUE NOT NULL,
                sop_class_uid TEXT,
                modality TEXT,
                instance_number INTEGER DEFAULT 1,
                slice_location REAL DEFAULT 0.0,
                file_path TEXT NOT NULL,
                uncompressed_size INTEGER NOT NULL,
                disk_size INTEGER NOT NULL,
                compressed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_studies_acc ON studies(accession_number);
            CREATE INDEX IF NOT EXISTS idx_studies_uid ON studies(study_instance_uid);
            CREATE INDEX IF NOT EXISTS idx_studies_pid ON studies(patient_id);
            CREATE INDEX IF NOT EXISTS idx_instances_study ON instances(study_id);
            """
        )
        self.conn.commit()

    def close(self) -> None:
        with self._timer_lock:
            for t in self._webhook_timers.values():
                t.cancel()
            self._webhook_timers.clear()
        with self.lock:
            self.conn.close()

    def schedule_stable_webhook(self, study_id: str, delay: float = 1.2) -> None:
        with self._timer_lock:
            existing = self._webhook_timers.pop(study_id, None)
            if existing:
                existing.cancel()
            if delay <= 0:
                threading.Thread(
                    target=self._fire_stable_webhook, args=(study_id,), daemon=True
                ).start()
                return
            timer = threading.Timer(delay, self._fire_stable_webhook, args=(study_id,))
            timer.daemon = True
            self._webhook_timers[study_id] = timer
            timer.start()

    def _fire_stable_webhook(self, study_id: str) -> None:
        with self._timer_lock:
            self._webhook_timers.pop(study_id, None)
        if not self.webhook_url:
            return
        study = self.get_study(study_id)
        if not study:
            return
        payload = {
            "event": "STABLE_STUDY",
            "tier": self.tier,
            "orthancStudyId": study["ID"],
            "accessionNumber": study["MainDicomTags"].get("AccessionNumber", ""),
            "studyInstanceUID": study["MainDicomTags"].get("StudyInstanceUID", ""),
            "patientId": study["PatientMainDicomTags"].get("PatientID", ""),
            "modality": (study.get("Modalities") or [""])[0],
            "instanceCount": study.get("InstanceCount", 0),
        }
        try:
            requests.post(self.webhook_url, json=payload, timeout=2.5)
        except Exception:
            pass

    def store_dicom_bytes(
        self,
        raw_bytes: bytes,
        fire_webhook_delay: float | None = 1.2,
        overrides: dict | None = None,
    ) -> dict:
        ds = pydicom.dcmread(BytesIO(raw_bytes), force=True)
        _validate_is_dicom(raw_bytes, ds)

        mutated = False
        if not _safe_str(getattr(ds, "SOPInstanceUID", "")):
            ds.SOPInstanceUID = _deterministic_uid_from_bytes(raw_bytes, "sop:")
            mutated = True
        if not _safe_str(getattr(ds, "SeriesInstanceUID", "")):
            ds.SeriesInstanceUID = _deterministic_uid_from_bytes(raw_bytes, "series:")
            mutated = True

        if overrides:
            pid = _safe_str(overrides.get("patientId"))
            pname = _safe_str(overrides.get("patientName"))
            pdob = _safe_str(overrides.get("patientBirthDate"))
            psex = _safe_str(overrides.get("patientSex"))
            acc = _safe_str(overrides.get("accessionNumber"))
            suid = _safe_str(overrides.get("studyInstanceUID"))
            sdesc = _safe_str(overrides.get("studyDescription"))
            mod = _safe_str(overrides.get("modality")).upper()
            if pid:
                ds.PatientID = pid
                mutated = True
            if pname:
                ds.PatientName = pname
                mutated = True
            if pdob:
                ds.PatientBirthDate = pdob
                mutated = True
            if psex:
                ds.PatientSex = psex
                mutated = True
            if acc:
                ds.AccessionNumber = acc
                mutated = True
            if suid:
                ds.StudyInstanceUID = suid
                mutated = True
            if sdesc:
                ds.StudyDescription = sdesc
                mutated = True
            if mod and not _safe_str(getattr(ds, "Modality", "")):
                ds.Modality = mod
                mutated = True

        sop_class_uid = _safe_str(getattr(ds, "SOPClassUID", "")) or "1.2.840.10008.5.1.4.1.1.7"
        sop_inst_uid = _safe_str(getattr(ds, "SOPInstanceUID", ""))
        if not hasattr(ds, "file_meta") or not getattr(ds.file_meta, "TransferSyntaxUID", None):
            fm = FileMetaDataset()
            fm.MediaStorageSOPClassUID = sop_class_uid
            fm.MediaStorageSOPInstanceUID = sop_inst_uid
            fm.TransferSyntaxUID = ExplicitVRLittleEndian
            ds.file_meta = fm
            mutated = True
        elif overrides and _safe_str(getattr(ds.file_meta, "MediaStorageSOPInstanceUID", "")) != sop_inst_uid:
            ds.file_meta.MediaStorageSOPInstanceUID = sop_inst_uid
            mutated = True

        if mutated:
            buf = BytesIO()
            try:
                pydicom.dcmwrite(buf, ds, enforce_file_format=True)
            except Exception:
                ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
                ds.is_implicit_VR = False
                ds.is_little_endian = True
                buf = BytesIO()
                pydicom.dcmwrite(buf, ds, enforce_file_format=True)
            raw_bytes = buf.getvalue()

        study_uid = _safe_str(getattr(ds, "StudyInstanceUID", "")) or generate_uid()
        series_uid = _safe_str(getattr(ds, "SeriesInstanceUID", "")) or generate_uid()
        sop_uid = _safe_str(getattr(ds, "SOPInstanceUID", "")) or generate_uid()
        sop_class = _safe_str(getattr(ds, "SOPClassUID", ""))
        patient_id = _safe_str(getattr(ds, "PatientID", ""))
        patient_name = _safe_str(getattr(ds, "PatientName", ""))
        patient_dob = _safe_str(getattr(ds, "PatientBirthDate", ""))
        patient_sex = _safe_str(getattr(ds, "PatientSex", ""))
        accession = _safe_str(getattr(ds, "AccessionNumber", ""))
        study_date = _safe_str(getattr(ds, "StudyDate", ""))
        study_time = _safe_str(getattr(ds, "StudyTime", ""))
        study_desc = _safe_str(getattr(ds, "StudyDescription", ""))
        modality = _safe_str(getattr(ds, "Modality", "OT")).upper() or "OT"
        instance_num = _safe_int(getattr(ds, "InstanceNumber", 1), 1)
        slice_loc = _safe_float(getattr(ds, "SliceLocation", 0.0), 0.0)

        study_id = orthanc_id_for(study_uid)
        series_id = orthanc_id_for(series_uid)
        inst_id = orthanc_id_for(sop_uid)
        ts = now_iso()

        uncompressed_size = len(raw_bytes)
        if self.storage_compression:
            disk_bytes = zlib.compress(raw_bytes, level=6)
            file_path = self.files_dir / f"{inst_id}.dcm.zlib"
            compressed_flag = 1
        else:
            disk_bytes = raw_bytes
            file_path = self.files_dir / f"{inst_id}.dcm"
            compressed_flag = 0

        file_path.write_bytes(disk_bytes)
        disk_size = len(disk_bytes)

        with self.lock:
            existing_study = self.conn.execute(
                "SELECT modalities FROM studies WHERE orthanc_id = ?", (study_id,)
            ).fetchone()
            mods = set()
            if existing_study and existing_study["modalities"]:
                mods.update(m for m in existing_study["modalities"].split(",") if m)
            if modality:
                mods.add(modality)
            mod_str = ",".join(sorted(mods))

            self.conn.execute(
                """
                INSERT INTO studies (
                    orthanc_id, study_instance_uid, patient_id, patient_name,
                    patient_birth_date, patient_sex, accession_number,
                    study_date, study_time, study_description, modalities, last_update
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(orthanc_id) DO UPDATE SET
                    patient_id = COALESCE(NULLIF(excluded.patient_id, ''), studies.patient_id),
                    patient_name = COALESCE(NULLIF(excluded.patient_name, ''), studies.patient_name),
                    patient_birth_date = COALESCE(NULLIF(excluded.patient_birth_date, ''), studies.patient_birth_date),
                    patient_sex = COALESCE(NULLIF(excluded.patient_sex, ''), studies.patient_sex),
                    accession_number = COALESCE(NULLIF(excluded.accession_number, ''), studies.accession_number),
                    study_date = COALESCE(NULLIF(excluded.study_date, ''), studies.study_date),
                    study_time = COALESCE(NULLIF(excluded.study_time, ''), studies.study_time),
                    study_description = COALESCE(NULLIF(excluded.study_description, ''), studies.study_description),
                    modalities = ?,
                    last_update = excluded.last_update
                """,
                (
                    study_id,
                    study_uid,
                    patient_id,
                    patient_name,
                    patient_dob,
                    patient_sex,
                    accession,
                    study_date,
                    study_time,
                    study_desc,
                    mod_str,
                    ts,
                    mod_str,
                ),
            )

            self.conn.execute(
                """
                INSERT INTO instances (
                    orthanc_id, study_id, series_instance_uid, series_id,
                    sop_instance_uid, sop_class_uid, modality, instance_number,
                    slice_location, file_path, uncompressed_size, disk_size, compressed, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(orthanc_id) DO UPDATE SET
                    file_path = excluded.file_path,
                    uncompressed_size = excluded.uncompressed_size,
                    disk_size = excluded.disk_size,
                    compressed = excluded.compressed,
                    created_at = excluded.created_at
                """,
                (
                    inst_id,
                    study_id,
                    series_uid,
                    series_id,
                    sop_uid,
                    sop_class,
                    modality,
                    instance_num,
                    slice_loc,
                    str(file_path),
                    uncompressed_size,
                    disk_size,
                    compressed_flag,
                    ts,
                ),
            )
            self.conn.commit()
            cnt_row = self.conn.execute(
                "SELECT COUNT(*) AS cnt FROM instances WHERE study_id = ?", (study_id,)
            ).fetchone()
            study_instance_count = int(cnt_row["cnt"]) if cnt_row else 1

        if fire_webhook_delay is not None:
            self.schedule_stable_webhook(study_id, delay=fire_webhook_delay)

        return {
            "ID": inst_id,
            "ParentStudy": study_id,
            "ParentSeries": series_id,
            "StudyInstanceUID": study_uid,
            "AccessionNumber": accession,
            "StudyInstanceCount": study_instance_count,
            "Status": "Success",
        }

    def _row_to_study_dict(self, row: sqlite3.Row) -> dict:
        study_id = row["orthanc_id"]
        inst_stats = self.conn.execute(
            """
            SELECT COUNT(*) AS cnt,
                   COUNT(DISTINCT series_id) AS series_cnt,
                   COALESCE(SUM(uncompressed_size), 0) AS raw_sz,
                   COALESCE(SUM(disk_size), 0) AS disk_sz
            FROM instances WHERE study_id = ?
            """,
            (study_id,),
        ).fetchone()
        series_rows = self.conn.execute(
            "SELECT DISTINCT series_id FROM instances WHERE study_id = ?", (study_id,)
        ).fetchall()
        modalities = [m for m in (row["modalities"] or "").split(",") if m]
        return {
            "ID": study_id,
            "Type": "Study",
            "IsStable": True,
            "LastUpdate": row["last_update"],
            "MainDicomTags": {
                "StudyInstanceUID": row["study_instance_uid"],
                "AccessionNumber": row["accession_number"] or "",
                "StudyDate": row["study_date"] or "",
                "StudyTime": row["study_time"] or "",
                "StudyDescription": row["study_description"] or "",
            },
            "PatientMainDicomTags": {
                "PatientID": row["patient_id"] or "",
                "PatientName": row["patient_name"] or "",
                "PatientBirthDate": row["patient_birth_date"] or "",
                "PatientSex": row["patient_sex"] or "",
            },
            "Series": [r["series_id"] for r in series_rows],
            "InstanceCount": int(inst_stats["cnt"]),
            "SeriesCount": int(inst_stats["series_cnt"]),
            "UncompressedSize": int(inst_stats["raw_sz"]),
            "DiskSize": int(inst_stats["disk_sz"]),
            "Modalities": modalities,
        }

    def list_studies(self, expand: bool = False) -> list:
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM studies ORDER BY last_update DESC, accession_number ASC"
            ).fetchall()
            if not expand:
                return [r["orthanc_id"] for r in rows]
            return [self._row_to_study_dict(r) for r in rows]

    def get_study(self, study_id: str) -> dict | None:
        with self.lock:
            row = self.conn.execute(
                "SELECT * FROM studies WHERE orthanc_id = ?", (study_id,)
            ).fetchone()
            if not row:
                return None
            return self._row_to_study_dict(row)

    def get_study_instances(self, study_id: str) -> list[dict] | None:
        with self.lock:
            exists = self.conn.execute(
                "SELECT 1 FROM studies WHERE orthanc_id = ?", (study_id,)
            ).fetchone()
            if not exists:
                return None
            rows = self.conn.execute(
                """
                SELECT * FROM instances
                WHERE study_id = ?
                ORDER BY instance_number ASC, slice_location ASC, created_at ASC
                """,
                (study_id,),
            ).fetchall()
            return [
                {
                    "ID": r["orthanc_id"],
                    "Type": "Instance",
                    "ParentSeries": r["series_id"],
                    "ParentStudy": r["study_id"],
                    "FileSize": int(r["uncompressed_size"]),
                    "DiskSize": int(r["disk_size"]),
                    "Compressed": bool(r["compressed"]),
                    "MainDicomTags": {
                        "SOPInstanceUID": r["sop_instance_uid"],
                        "SOPClassUID": r["sop_class_uid"] or "",
                        "InstanceNumber": str(r["instance_number"]),
                        "Modality": r["modality"] or "",
                        "SliceLocation": str(r["slice_location"]),
                    },
                }
                for r in rows
            ]

    def read_instance_bytes(self, inst_id: str) -> tuple[bytes, sqlite3.Row] | None:
        with self.lock:
            row = self.conn.execute(
                "SELECT * FROM instances WHERE orthanc_id = ?", (inst_id,)
            ).fetchone()
        if not row:
            return None
        fp = Path(row["file_path"])
        if not fp.exists():
            return None
        raw = fp.read_bytes()
        if row["compressed"]:
            raw = zlib.decompress(raw)
        return raw, row

    def delete_study(self, study_id: str) -> bool:
        with self.lock:
            exists = self.conn.execute(
                "SELECT 1 FROM studies WHERE orthanc_id = ?", (study_id,)
            ).fetchone()
            if not exists:
                return False
            inst_rows = self.conn.execute(
                "SELECT file_path FROM instances WHERE study_id = ?", (study_id,)
            ).fetchall()
            for ir in inst_rows:
                try:
                    Path(ir["file_path"]).unlink(missing_ok=True)
                except OSError:
                    pass
            self.conn.execute("DELETE FROM instances WHERE study_id = ?", (study_id,))
            self.conn.execute("DELETE FROM studies WHERE orthanc_id = ?", (study_id,))
            self.conn.commit()
            return True

    def find_studies(self, query: dict, expand: bool = False) -> list:
        with self.lock:
            rows = self.conn.execute("SELECT * FROM studies").fetchall()
            matches = []
            q_uid = _safe_str(query.get("StudyInstanceUID"))
            q_acc = _safe_str(query.get("AccessionNumber"))
            q_pid = _safe_str(query.get("PatientID"))
            q_mod = _safe_str(query.get("Modality") or query.get("ModalitiesInStudy"))

            for row in rows:
                if q_uid and not _dicom_wildcard_match(q_uid, row["study_instance_uid"] or ""):
                    continue
                if q_acc and not _dicom_wildcard_match(q_acc, row["accession_number"] or ""):
                    continue
                if q_pid and not _dicom_wildcard_match(q_pid, row["patient_id"] or ""):
                    continue
                if q_mod and q_mod.upper() not in (row["modalities"] or "").upper():
                    continue
                matches.append(self._row_to_study_dict(row) if expand else row["orthanc_id"])
            return matches

    def get_statistics(self) -> dict:
        with self.lock:
            study_cnt = self.conn.execute("SELECT COUNT(*) FROM studies").fetchone()[0]
            patient_cnt = self.conn.execute(
                "SELECT COUNT(DISTINCT patient_id) FROM studies WHERE patient_id != ''"
            ).fetchone()[0]
            inst_row = self.conn.execute(
                """
                SELECT COUNT(*) AS cnt,
                       COUNT(DISTINCT series_id) AS series_cnt,
                       COALESCE(SUM(disk_size), 0) AS disk_sz,
                       COALESCE(SUM(uncompressed_size), 0) AS raw_sz
                FROM instances
                """
            ).fetchone()
        disk_sz = int(inst_row["disk_sz"])
        raw_sz = int(inst_row["raw_sz"])
        ratio = round((disk_sz / raw_sz) * 100.0, 1) if raw_sz > 0 else 100.0
        return {
            "CountPatients": int(patient_cnt),
            "CountStudies": int(study_cnt),
            "CountSeries": int(inst_row["series_cnt"]),
            "CountInstances": int(inst_row["cnt"]),
            "TotalDiskSize": disk_sz,
            "TotalUncompressedSize": raw_sz,
            "TotalDiskSizeMB": round(disk_sz / (1024 * 1024), 2),
            "TotalUncompressedSizeMB": round(raw_sz / (1024 * 1024), 2),
            "CompressionRatio": ratio,
        }

    def list_worklists(self) -> list[dict]:
        items = []
        for wl_file in sorted(self.worklist_dir.glob("*.wl")):
            try:
                ds = pydicom.dcmread(str(wl_file), force=True)
                sps = ds.ScheduledProcedureStepSequence[0] if getattr(ds, "ScheduledProcedureStepSequence", None) else Dataset()
                items.append(
                    {
                        "file": wl_file.name,
                        "accessionNumber": _safe_str(getattr(ds, "AccessionNumber", "")),
                        "patientId": _safe_str(getattr(ds, "PatientID", "")),
                        "patientName": _safe_str(getattr(ds, "PatientName", "")),
                        "modality": _safe_str(getattr(sps, "Modality", "")),
                        "scheduledStationAet": _safe_str(getattr(sps, "ScheduledStationAETitle", "")),
                        "scheduledStartDate": _safe_str(getattr(sps, "ScheduledProcedureStepStartDate", "")),
                        "scheduledStartTime": _safe_str(getattr(sps, "ScheduledProcedureStepStartTime", "")),
                        "procedureDescription": _safe_str(
                            getattr(sps, "ScheduledProcedureStepDescription", "")
                            or getattr(ds, "RequestedProcedureDescription", "")
                        ),
                        "scheduledProcedureStepId": _safe_str(getattr(sps, "ScheduledProcedureStepID", "")),
                        "studyInstanceUID": _safe_str(getattr(ds, "StudyInstanceUID", "")),
                    }
                )
            except Exception as exc:
                items.append({"file": wl_file.name, "error": str(exc)})
        return items

    def write_worklist(self, payload: dict) -> Path:
        acc = _safe_str(payload.get("accessionNumber"))
        if not acc:
            raise ValueError("accessionNumber is required")

        fm = FileMetaDataset()
        fm.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.31"
        fm.MediaStorageSOPInstanceUID = generate_uid()
        fm.TransferSyntaxUID = ExplicitVRLittleEndian

        ds = FileDataset("", {}, file_meta=fm, preamble=b"\x00" * 128)
        ds.is_little_endian = True
        ds.is_implicit_VR = False
        ds.SpecificCharacterSet = "ISO_IR 100"
        ds.PatientID = _safe_str(payload.get("patientId"), "MRN0000")
        ds.PatientName = _safe_str(payload.get("patientName"), "DOE^JANE")
        ds.PatientBirthDate = _safe_str(payload.get("patientBirthDate"), "19800101")
        ds.PatientSex = _safe_str(payload.get("patientSex"), "O")[:1]
        ds.AccessionNumber = acc
        ds.RequestedProcedureID = _safe_str(payload.get("requestedProcedureId"), f"RP-{acc}")
        ds.RequestedProcedureDescription = _safe_str(
            payload.get("procedureDescription"), "Diagnostic Imaging"
        )[:64]
        ds.StudyInstanceUID = _safe_str(payload.get("studyInstanceUID")) or generate_uid()

        sps = Dataset()
        sps.Modality = _safe_str(payload.get("modality"), "CT").upper()
        sps.ScheduledStationAETitle = _safe_str(payload.get("scheduledStationAet"), "DAL_CT_ED1")
        sps.ScheduledProcedureStepStartDate = _safe_str(payload.get("scheduledStartDate"), "20261210")
        sps.ScheduledProcedureStepStartTime = _safe_str(payload.get("scheduledStartTime"), "090000")
        sps.ScheduledProcedureStepDescription = _safe_str(
            payload.get("procedureDescription"), "Diagnostic Imaging"
        )[:64]
        sps.ScheduledProcedureStepID = _safe_str(
            payload.get("scheduledProcedureStepId"), f"SPS-{acc}"
        )[:16]
        sps.ScheduledPerformingPhysicianName = ""
        ds.ScheduledProcedureStepSequence = Sequence([sps])

        out_path = self.worklist_dir / f"{acc}.wl"
        ds.save_as(str(out_path), enforce_file_format=True)
        return out_path

    def delete_worklist(self, accession: str) -> bool:
        clean = re.sub(r"[^A-Za-z0-9._-]", "", accession)
        target = self.worklist_dir / f"{clean}.wl"
        if target.exists():
            target.unlink()
            return True
        return False


def start_dicom_server(store: PacsStore) -> AE:
    def handle_echo(event):
        return 0x0000

    def handle_store(event):
        try:
            ds = event.dataset
            ds.file_meta = event.file_meta
            buf = BytesIO()
            pydicom.dcmwrite(buf, ds, enforce_file_format=True)
            store.store_dicom_bytes(buf.getvalue(), fire_webhook_delay=1.5)
            return 0x0000
        except Exception as exc:
            print(f"[{store.dicom_aet}] C-STORE error: {exc}", file=sys.stderr)
            return 0xC000

    def handle_find(event):
        req = event.identifier
        q_pid = _safe_str(getattr(req, "PatientID", ""))
        q_pname = _safe_str(getattr(req, "PatientName", ""))
        q_acc = _safe_str(getattr(req, "AccessionNumber", ""))
        q_sps = req.ScheduledProcedureStepSequence[0] if getattr(req, "ScheduledProcedureStepSequence", None) else None
        q_mod = _safe_str(getattr(q_sps, "Modality", "")) if q_sps is not None else ""
        q_aet = _safe_str(getattr(q_sps, "ScheduledStationAETitle", "")) if q_sps is not None else ""
        q_date = _safe_str(getattr(q_sps, "ScheduledProcedureStepStartDate", "")) if q_sps is not None else ""

        for wl_file in sorted(store.worklist_dir.glob("*.wl")):
            if event.is_cancelled:
                yield (0xFE00, None)
                return
            try:
                ds = pydicom.dcmread(str(wl_file), force=True)
                sps = ds.ScheduledProcedureStepSequence[0] if getattr(ds, "ScheduledProcedureStepSequence", None) else Dataset()
                if not _dicom_wildcard_match(q_pid, _safe_str(getattr(ds, "PatientID", ""))):
                    continue
                if not _dicom_wildcard_match(q_pname, _safe_str(getattr(ds, "PatientName", ""))):
                    continue
                if not _dicom_wildcard_match(q_acc, _safe_str(getattr(ds, "AccessionNumber", ""))):
                    continue
                if not _dicom_wildcard_match(q_mod, _safe_str(getattr(sps, "Modality", ""))):
                    continue
                if not _dicom_wildcard_match(q_aet, _safe_str(getattr(sps, "ScheduledStationAETitle", ""))):
                    continue
                if not _dicom_wildcard_match(q_date, _safe_str(getattr(sps, "ScheduledProcedureStepStartDate", ""))):
                    continue

                resp_ds = Dataset()
                for elem in ds:
                    if elem.tag.group >= 0x0008:
                        resp_ds.add(elem)
                yield (0xFF00, resp_ds)
            except Exception:
                continue

    ae = AE(ae_title=store.dicom_aet)
    ae.supported_contexts = (
        list(VerificationPresentationContexts)
        + list(AllStoragePresentationContexts)
    )
    ae.add_supported_context(ModalityWorklistInformationFind)

    handlers = [
        (evt.EVT_C_ECHO, handle_echo),
        (evt.EVT_C_STORE, handle_store),
        (evt.EVT_C_FIND, handle_find),
    ]
    ae.start_server(("0.0.0.0", store.dicom_port), block=False, evt_handlers=handlers)
    return ae


LOGIN_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sign In — __TITLE__</title>
<style>
  :root {
    --bg: #0f172a;
    --card: #ffffff;
    --navy: #0f172a;
    --slate: #334155;
    --muted: #64748b;
    --border: #cbd5e1;
    --sky: #0284c7;
    --accent: __ACCENT__;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(circle at top right, #1e293b 0%, #0f172a 60%, #020617 100%);
    color: var(--navy);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .shell {
    width: 100%;
    max-width: 820px;
    display: grid;
    grid-template-columns: 1.1fr 0.9fr;
    gap: 20px;
  }
  @media (max-width: 740px) { .shell { grid-template-columns: 1fr; } }
  .card {
    background: var(--card);
    border-radius: 14px;
    padding: 28px;
    box-shadow: 0 24px 50px rgba(0, 0, 0, 0.35);
    border-top: 4px solid var(--accent);
  }
  .header { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
  .header h1 { margin: 0; font-size: 20px; font-weight: 700; }
  .badge {
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    background: var(--accent);
    color: #fff;
  }
  .sub { font-size: 13px; color: var(--muted); margin-bottom: 20px; }
  label { display: block; font-size: 12px; font-weight: 600; color: var(--slate); margin-bottom: 6px; }
  input {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 14px;
    margin-bottom: 14px;
    outline: none;
  }
  input:focus { border-color: var(--sky); box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.15); }
  .btn-submit {
    width: 100%;
    padding: 11px 16px;
    border: none;
    border-radius: 8px;
    background: var(--navy);
    color: #fff;
    font-size: 14px;
    font-weight: 700;
    cursor: pointer;
  }
  .btn-submit:hover { background: #1e293b; }
  .btn-submit:disabled { opacity: 0.6; cursor: wait; }
  .error {
    display: none;
    background: #fff1f2;
    border: 1px solid #fecdd3;
    color: #be123c;
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 13px;
    margin-bottom: 14px;
  }
  .personas {
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 14px;
    padding: 24px;
    color: #f8fafc;
  }
  .personas h2 { margin: 0 0 6px 0; font-size: 15px; }
  .personas p { margin: 0 0 14px 0; font-size: 12px; color: #94a3b8; }
  .persona-btn {
    width: 100%;
    text-align: left;
    background: rgba(15, 23, 42, 0.7);
    border: 1px solid rgba(148, 163, 184, 0.25);
    color: #f8fafc;
    border-radius: 10px;
    padding: 10px 12px;
    margin-bottom: 8px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .persona-btn:hover { background: rgba(30, 41, 59, 0.95); border-color: #38bdf8; }
  .persona-role { font-size: 11px; color: #38bdf8; font-weight: 700; }
  .persona-name { font-size: 13px; font-weight: 600; }
  .persona-creds { font-family: ui-monospace, monospace; font-size: 11px; color: #cbd5e1; }
  .footer-links { margin-top: 16px; display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
  .footer-links a { color: var(--sky); text-decoration: none; font-weight: 600; }
</style>
</head>
<body>
<div class="shell">
  <section class="card">
    <div class="header">
      <h1>__TITLE__</h1>
      <span class="badge">__TIER__</span>
    </div>
    <div class="sub">Web PACS Explorer &amp; DICOM Viewer Sign-In &middot; AET: <strong>__AET__</strong> (Port __HTTP_PORT__ / DICOM __DICOM_PORT__)</div>

    <div class="error" id="errBox"></div>

    <form id="loginForm" onsubmit="submitLogin(event)">
      <label for="username">Username</label>
      <input id="username" name="username" autocomplete="username" placeholder="e.g. radiologist" required />

      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" placeholder="Enter password" required />

      <button class="btn-submit" id="submitBtn" type="submit">Sign In to PACS</button>
    </form>

    <div class="footer-links">
      <span>Cookie session &middot; Basic Auth also supported for APIs</span>
      <a href="http://localhost:3006" target="_blank">Open RIS Portal &rarr;</a>
    </div>
  </section>

  <aside class="personas">
    <h2>Quick-Fill Clinical Accounts</h2>
    <p>Same credentials as the RIS Portal (`http://localhost:3006`). Click any persona to fill and sign in:</p>
    <button type="button" class="persona-btn" onclick="quickLogin('radiologist','Radio@123')">
      <div><div class="persona-role">RADIOLOGIST</div><div class="persona-name">Dr. Victor Sterling</div></div>
      <div class="persona-creds">radiologist / Radio@123</div>
    </button>
    <button type="button" class="persona-btn" onclick="quickLogin('admin','Admin@123')">
      <div><div class="persona-role">ADMIN</div><div class="persona-name">Sarah Jenkins</div></div>
      <div class="persona-creds">admin / Admin@123</div>
    </button>
    <button type="button" class="persona-btn" onclick="quickLogin('doctor','Doctor@123')">
      <div><div class="persona-role">DOCTOR</div><div class="persona-name">Dr. Aris Thorne</div></div>
      <div class="persona-creds">doctor / Doctor@123</div>
    </button>
    <button type="button" class="persona-btn" onclick="quickLogin('technologist','Tech@123')">
      <div><div class="persona-role">TECHNOLOGIST</div><div class="persona-name">Alex Rivera</div></div>
      <div class="persona-creds">technologist / Tech@123</div>
    </button>
  </aside>
</div>

<script>
function getSafeNext() {
  const raw = new URLSearchParams(location.search).get('next') || '/ui/app/';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  return '/ui/app/';
}

async function doLogin(username, password) {
  const errBox = document.getElementById('errBox');
  const btn = document.getElementById('submitBtn');
  errBox.style.display = 'none';
  btn.disabled = true;
  try {
    const res = await fetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Invalid username or password');
    }
    location.href = getSafeNext();
  } catch (err) {
    errBox.textContent = err.message || 'Sign-in failed';
    errBox.style.display = 'block';
    btn.disabled = false;
  }
}

function submitLogin(e) {
  e.preventDefault();
  const u = document.getElementById('username').value.trim();
  const p = document.getElementById('password').value;
  doLogin(u, p);
}

function quickLogin(u, p) {
  document.getElementById('username').value = u;
  document.getElementById('password').value = p;
  doLogin(u, p);
}
</script>
</body>
</html>
"""


EXPLORER_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>__TITLE__</title>
<style>
  :root {
    --bg: #f1f5f9;
    --card: #ffffff;
    --navy: #0f172a;
    --slate: #1e293b;
    --muted: #64748b;
    --border: #cbd5e1;
    --emerald: #059669;
    --violet: #7c3aed;
    --sky: #0284c7;
    --rose: #e11d48;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--navy); }
  header { background: var(--navy); color: #f8fafc; padding: 14px 24px; display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid __ACCENT__; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand h1 { margin: 0; font-size: 18px; font-weight: 700; }
  .badge { padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; background: __ACCENT__; color: #fff; }
  .meta { font-size: 12px; color: #cbd5e1; display: flex; gap: 16px; align-items: center; }
  .meta a { color: #38bdf8; text-decoration: none; font-weight: 600; }
  main { max-width: 1360px; margin: 20px auto; padding: 0 20px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-bottom: 18px; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }
  .kpi .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); font-weight: 600; }
  .kpi .val { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .kpi .sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 12px; }
  .tabs { display: flex; gap: 8px; }
  .tab { padding: 8px 14px; border-radius: 8px; border: 1px solid var(--border); background: #fff; cursor: pointer; font-weight: 600; font-size: 13px; color: var(--slate); }
  .tab.active { background: var(--navy); color: #fff; border-color: var(--navy); }
  .search { padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; min-width: 300px; font-size: 13px; }
  .panel { background: var(--card); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { background: #f8fafc; text-align: left; padding: 10px 12px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); border-bottom: 1px solid var(--border); }
  td { padding: 10px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: middle; }
  tr:hover td { background: #f8fafc; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; background: #e2e8f0; color: var(--slate); }
  .pill-mod { background: #e0f2fe; color: #0369a1; }
  .actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .btn { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border); background: #fff; cursor: pointer; font-size: 12px; font-weight: 600; text-decoration: none; color: var(--navy); display: inline-flex; align-items: center; gap: 4px; }
  .btn:hover { background: #f1f5f9; }
  .btn-primary { background: var(--sky); color: #fff; border-color: var(--sky); }
  .btn-primary:hover { background: #0369a1; }
  .btn-peer { background: var(--violet); color: #fff; border-color: var(--violet); }
  .btn-peer:hover { background: #6d28d9; }
  .btn-danger { color: var(--rose); border-color: #fecdd3; }
  .btn-danger:hover { background: #fff1f2; }
  .toast { position: fixed; bottom: 20px; right: 20px; background: var(--navy); color: #fff; padding: 12px 16px; border-radius: 8px; font-size: 13px; box-shadow: 0 10px 25px rgba(0,0,0,0.2); display: none; max-width: 440px; z-index: 50; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <h1>__TITLE__</h1>
    <span class="badge" id="tierBadge">__TIER__</span>
  </div>
  <div class="meta">
    <span>AET: <strong id="aetVal">...</strong></span>
    <span>DICOM: <strong id="dicomPortVal">...</strong></span>
    <span>Compression: <strong id="compVal">...</strong></span>
    <span>User: <strong id="userVal">__USER__</strong></span>
    <a href="http://localhost:3006" target="_blank">Open RIS Portal &rarr;</a>
    <button class="btn" style="padding:4px 10px;background:#1e293b;color:#f8fafc;border-color:#475569;" onclick="logoutPacs()">Sign Out</button>
  </div>
</header>
<main>
  <section class="kpis">
    <div class="kpi"><div class="label">Stored Studies</div><div class="val" id="kpiStudies">-</div><div class="sub" id="kpiPatients">- patients</div></div>
    <div class="kpi"><div class="label">Total Slices / Instances</div><div class="val" id="kpiInstances">-</div><div class="sub" id="kpiSeries">- series</div></div>
    <div class="kpi"><div class="label">Storage Utilization</div><div class="val" id="kpiDisk">-</div><div class="sub" id="kpiRaw">-</div></div>
    <div class="kpi"><div class="label">Modality Worklist (.wl)</div><div class="val" id="kpiMwl">-</div><div class="sub">DICOM C-FIND MWL queue</div></div>
  </section>

  <div class="toolbar">
    <div class="tabs">
      <button class="tab active" id="tabStudies" onclick="switchTab('studies')">Stored Studies</button>
      <button class="tab" id="tabMwl" onclick="switchTab('mwl')">Modality Worklist (.wl)</button>
    </div>
    <div style="display:flex; gap:8px; align-items:center;">
      <input class="search" id="searchInput" placeholder="Filter by MRN, Patient Name, Accession, Modality..." oninput="renderTables()" />
      <button class="btn" onclick="refreshAll()">Refresh</button>
    </div>
  </div>

  <section class="panel" id="studiesPanel">
    <table>
      <thead>
        <tr>
          <th>Accession</th>
          <th>Patient (MRN)</th>
          <th>Modality</th>
          <th>Study Description</th>
          <th>Slices</th>
          <th>Disk / Raw</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody id="studiesBody"></tbody>
    </table>
  </section>

  <section class="panel" id="mwlPanel" style="display:none;">
    <table>
      <thead>
        <tr>
          <th>Accession</th>
          <th>Patient (MRN)</th>
          <th>Modality</th>
          <th>Station AET</th>
          <th>Scheduled Date/Time</th>
          <th>Procedure</th>
          <th>File</th>
        </tr>
      </thead>
      <tbody id="mwlBody"></tbody>
    </table>
  </section>
</main>
<div class="toast" id="toast"></div>

<script>
let state = { system: {}, stats: {}, studies: [], worklists: [], peers: [], tab: 'studies' };

function showToast(msg, ms = 4200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window._toastT);
  window._toastT = setTimeout(() => { el.style.display = 'none'; }, ms);
}

function fmtBytes(b) {
  if (!b) return '0 B';
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function switchTab(tab) {
  state.tab = tab;
  document.getElementById('studiesPanel').style.display = tab === 'studies' ? '' : 'none';
  document.getElementById('mwlPanel').style.display = tab === 'mwl' ? '' : 'none';
  document.getElementById('tabStudies').classList.toggle('active', tab === 'studies');
  document.getElementById('tabMwl').classList.toggle('active', tab === 'mwl');
}

async function logoutPacs() {
  await fetch('/auth/logout', { method: 'POST' });
  location.href = '/login';
}

async function fetchJsonAuth(url) {
  const res = await fetch(url);
  if (res.status === 401) {
    location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
    throw new Error('Authentication required');
  }
  return res.json();
}

async function refreshAll() {
  const [sys, stats, studies, wl, peers] = await Promise.all([
    fetchJsonAuth('/system'),
    fetchJsonAuth('/statistics'),
    fetchJsonAuth('/studies?expand'),
    fetchJsonAuth('/ris-sync/worklists'),
    fetchJsonAuth('/peers'),
  ]);
  state.system = sys;
  state.stats = stats;
  state.studies = studies;
  state.worklists = wl.worklists || [];
  state.peers = peers || [];

  document.getElementById('aetVal').textContent = sys.DicomAet;
  document.getElementById('dicomPortVal').textContent = sys.DicomPort;
  document.getElementById('compVal').textContent = sys.StorageCompression ? 'zlib ON' : 'OFF (raw)';
  document.getElementById('kpiStudies').textContent = stats.CountStudies;
  document.getElementById('kpiPatients').textContent = stats.CountPatients + ' patients';
  document.getElementById('kpiInstances').textContent = stats.CountInstances;
  document.getElementById('kpiSeries').textContent = stats.CountSeries + ' series';
  document.getElementById('kpiDisk').textContent = fmtBytes(stats.TotalDiskSize);
  document.getElementById('kpiRaw').textContent = 'Raw: ' + fmtBytes(stats.TotalUncompressedSize) + ' (' + stats.CompressionRatio + '%)';
  document.getElementById('kpiMwl').textContent = state.worklists.length;
  renderTables();
}

function renderTables() {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const peer = state.peers[0];
  const peerLabel = peer ? ('Move to ' + peer.charAt(0).toUpperCase() + peer.slice(1)) : null;

  const sBody = document.getElementById('studiesBody');
  const filteredStudies = state.studies.filter(s => {
    if (!q) return true;
    const hay = [
      s.MainDicomTags?.AccessionNumber,
      s.MainDicomTags?.StudyDescription,
      s.MainDicomTags?.StudyInstanceUID,
      s.PatientMainDicomTags?.PatientID,
      s.PatientMainDicomTags?.PatientName,
      ...(s.Modalities || []),
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });

  if (!filteredStudies.length) {
    sBody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b;padding:24px;">No DICOM studies stored yet.</td></tr>';
  } else {
    sBody.innerHTML = filteredStudies.map(s => {
      const uid = s.MainDicomTags?.StudyInstanceUID || '';
      const acc = s.MainDicomTags?.AccessionNumber || '-';
      const pid = s.PatientMainDicomTags?.PatientID || '-';
      const pname = s.PatientMainDicomTags?.PatientName || '-';
      const mods = (s.Modalities || []).join(', ') || '-';
      const desc = s.MainDicomTags?.StudyDescription || '-';
      return `<tr>
        <td class="mono"><strong>${esc(acc)}</strong></td>
        <td><div><strong>${esc(pname)}</strong></div><div class="mono" style="color:#64748b;">${esc(pid)}</div></td>
        <td><span class="pill pill-mod">${esc(mods)}</span></td>
        <td>${esc(desc)}<div class="mono" style="color:#94a3b8;font-size:11px;">${esc(uid)}</div></td>
        <td><strong>${s.InstanceCount}</strong></td>
        <td class="mono">${fmtBytes(s.DiskSize)} / ${fmtBytes(s.UncompressedSize)}</td>
        <td>
          <div class="actions">
            <a class="btn btn-primary" href="/persistent-vision/index.html?study=${encodeURIComponent(uid)}">PersistentVision</a>
            <a class="btn" href="/ohif/viewer?StudyInstanceUIDs=${encodeURIComponent(uid)}">OHIF</a>
            ${peer ? `<button class="btn btn-peer" onclick="verifiedMove('${esc(s.ID)}','${esc(acc)}','${esc(peer)}')">${esc(peerLabel)}</button>` : ''}
            <button class="btn btn-danger" onclick="deleteStudy('${esc(s.ID)}','${esc(acc)}')">Delete</button>
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  const mBody = document.getElementById('mwlBody');
  const filteredWl = state.worklists.filter(w => {
    if (!q) return true;
    return JSON.stringify(w).toLowerCase().includes(q);
  });
  if (!filteredWl.length) {
    mBody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b;padding:24px;">No Modality Worklist (.wl) entries.</td></tr>';
  } else {
    mBody.innerHTML = filteredWl.map(w => `<tr>
      <td class="mono"><strong>${esc(w.accessionNumber)}</strong></td>
      <td><div><strong>${esc(w.patientName)}</strong></div><div class="mono" style="color:#64748b;">${esc(w.patientId)}</div></td>
      <td><span class="pill pill-mod">${esc(w.modality)}</span></td>
      <td class="mono">${esc(w.scheduledStationAet)}</td>
      <td class="mono">${esc(w.scheduledStartDate)} ${esc(w.scheduledStartTime)}</td>
      <td>${esc(w.procedureDescription)}</td>
      <td class="mono">${esc(w.file)}</td>
    </tr>`).join('');
  }
}

async function verifiedMove(studyId, acc, peer) {
  if (!confirm(`Verified Move study ${acc} to peer "${peer}" and remove from this server?`)) return;
  showToast(`Transferring ${acc} to ${peer}...`);
  try {
    const res = await fetch(`/peers/${encodeURIComponent(peer)}/store`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Resources: [studyId], Synchronous: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (!data.Verified) throw new Error('Peer verification did not confirm full instance count.');
    const delRes = await fetch(`/studies/${encodeURIComponent(studyId)}`, { method: 'DELETE' });
    if (!delRes.ok) throw new Error(`Transferred to ${peer}, but local delete returned ${delRes.status}`);
    showToast(`Verified Move complete for ${acc} (${data.InstancesSent} slices -> ${peer}).`);
    await refreshAll();
  } catch (err) {
    showToast('Move failed: ' + err.message, 6000);
  }
}

async function deleteStudy(studyId, acc) {
  if (!confirm(`Delete study ${acc} from this server?`)) return;
  const res = await fetch(`/studies/${encodeURIComponent(studyId)}`, { method: 'DELETE' });
  if (res.ok) {
    showToast(`Deleted study ${acc}.`);
    await refreshAll();
  } else {
    showToast(`Delete failed (HTTP ${res.status}).`);
  }
}

refreshAll();
</script>
</body>
</html>
"""


VIEWER_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>DICOM Web Viewer — __TITLE__</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #020617; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
  header { background: #0f172a; border-bottom: 1px solid #1e293b; padding: 10px 16px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; }
  .title { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 700; }
  .pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #0284c7; color: #fff; }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; font-size: 12px; }
  .ctrl-group { display: flex; align-items: center; gap: 6px; background: #1e293b; padding: 4px 10px; border-radius: 6px; }
  button, select { background: #334155; color: #f8fafc; border: 1px solid #475569; border-radius: 5px; padding: 4px 8px; font-size: 12px; cursor: pointer; }
  button:hover { background: #475569; }
  button.active { background: #0284c7; border-color: #38bdf8; }
  input[type="range"] { accent-color: #38bdf8; cursor: pointer; }
  .workspace { flex: 1; display: flex; position: relative; overflow: hidden; }
  .viewport { flex: 1; position: relative; display: flex; align-items: center; justify-content: center; background: #000; overflow: hidden; }
  canvas { max-width: 100%; max-height: 100%; image-rendering: pixelated; }
  .hud { position: absolute; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.45; color: #38bdf8; text-shadow: 0 1px 3px #000; pointer-events: none; }
  .hud-tl { top: 14px; left: 16px; }
  .hud-tr { top: 14px; right: 16px; text-align: right; }
  .hud-bl { bottom: 14px; left: 16px; }
  .hud-br { bottom: 14px; right: 16px; text-align: right; }
  .sidebar { width: 320px; background: #0f172a; border-left: 1px solid #1e293b; padding: 12px; overflow-y: auto; display: none; font-size: 12px; }
  .sidebar.open { display: block; }
  .tag-row { display: flex; justify-content: space-between; gap: 8px; padding: 5px 0; border-bottom: 1px solid #1e293b; }
  .tag-k { color: #94a3b8; }
  .tag-v { color: #f8fafc; font-family: ui-monospace, monospace; text-align: right; word-break: break-all; }
  .empty { color: #94a3b8; text-align: center; padding: 20px; }
</style>
</head>
<body>
<header>
  <div class="title">
    <a href="/ui/app/" style="color:#38bdf8;text-decoration:none;">&larr; Explorer</a>
    <span>|</span>
    <span>__VIEWER_MODE__</span>
    <span class="pill">__TIER__</span>
  </div>
  <div class="controls">
    <div class="ctrl-group">
      <span>Slice:</span>
      <input type="range" id="sliceSlider" min="0" max="0" value="0" oninput="goSlice(Number(this.value))" />
      <span id="sliceLabel">0 / 0</span>
      <button id="cineBtn" onclick="toggleCine()">Play</button>
    </div>
    <div class="ctrl-group">
      <span>Preset:</span>
      <select id="presetSelect" onchange="applyPreset(this.value)">
        <option value="auto">Auto / DICOM</option>
        <option value="40,400">CT Soft Tissue (40/400)</option>
        <option value="-600,1500">CT Lung (-600/1500)</option>
        <option value="400,1800">CT Bone (400/1800)</option>
        <option value="600,1200">MR Standard (600/1200)</option>
      </select>
      <span>WC:</span><input type="range" id="wcSlider" min="-1000" max="3000" value="400" oninput="onWLInput()" style="width:80px;" />
      <span>WW:</span><input type="range" id="wwSlider" min="1" max="4096" value="1000" oninput="onWLInput()" style="width:80px;" />
    </div>
    <div class="ctrl-group">
      <button id="invertBtn" onclick="toggleInvert()">Invert</button>
      <button onclick="setZoom(viewer.zoom * 1.25)">Zoom +</button>
      <button onclick="setZoom(viewer.zoom / 1.25)">Zoom -</button>
      <button onclick="resetView()">Reset</button>
      <button id="tagsBtn" onclick="toggleTags()">DICOM Tags</button>
    </div>
  </div>
</header>

<div class="workspace">
  <div class="viewport" id="viewport">
    <canvas id="canvas" width="256" height="256"></canvas>
    <div class="hud hud-tl" id="hudTL">Loading study...</div>
    <div class="hud hud-tr" id="hudTR"></div>
    <div class="hud hud-bl" id="hudBL"></div>
    <div class="hud hud-br" id="hudBR"></div>
  </div>
  <aside class="sidebar" id="tagsSidebar">
    <h3 style="margin:0 0 10px 0;font-size:13px;">DICOM Instance Metadata</h3>
    <div id="tagsList"></div>
  </aside>
</div>

<script>
const viewer = {
  studyUid: new URLSearchParams(location.search).get('study') || new URLSearchParams(location.search).get('StudyInstanceUIDs') || '',
  study: null,
  instances: [],
  cache: new Map(),
  idx: 0,
  wc: 400,
  ww: 1000,
  autoWc: 400,
  autoWw: 1000,
  invert: false,
  zoom: 1.0,
  cineTimer: null,
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function fetchJsonAuth(url, opts) {
  const res = await fetch(url, opts);
  if (res.status === 401) {
    location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
    throw new Error('Authentication required');
  }
  return res.json();
}

async function initViewer() {
  if (!viewer.studyUid) {
    document.getElementById('hudTL').textContent = 'Missing ?study= StudyInstanceUID parameter.';
    return;
  }
  const found = await fetchJsonAuth('/tools/find', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ Level: 'Study', Query: { StudyInstanceUID: viewer.studyUid }, Expand: true }),
  });

  if (!found.length) {
    document.getElementById('hudTL').textContent = 'Study not found on this PACS tier: ' + viewer.studyUid;
    return;
  }
  viewer.study = found[0];
  viewer.instances = await fetchJsonAuth(`/studies/${encodeURIComponent(viewer.study.ID)}/instances`);
  const slider = document.getElementById('sliceSlider');
  slider.max = Math.max(0, viewer.instances.length - 1);
  if (viewer.instances.length) {
    await goSlice(0, true);
  }
}

async function loadFrame(instId) {
  if (viewer.cache.has(instId)) return viewer.cache.get(instId);
  const data = await fetchJsonAuth(`/instances/${encodeURIComponent(instId)}/frame-raw`);
  const bin = atob(data.pixelsBase64Float32);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const floats = new Float32Array(bytes.buffer);
  const frame = { ...data, floats };
  viewer.cache.set(instId, frame);
  return frame;
}

async function goSlice(idx, firstLoad = false) {
  if (!viewer.instances.length) return;
  viewer.idx = Math.max(0, Math.min(viewer.instances.length - 1, idx));
  document.getElementById('sliceSlider').value = viewer.idx;
  document.getElementById('sliceLabel').textContent = `${viewer.idx + 1} / ${viewer.instances.length}`;
  const inst = viewer.instances[viewer.idx];
  const frame = await loadFrame(inst.ID);
  if (firstLoad) {
    viewer.autoWc = frame.windowCenter;
    viewer.autoWw = Math.max(1, frame.windowWidth);
    viewer.wc = viewer.autoWc;
    viewer.ww = viewer.autoWw;
    document.getElementById('wcSlider').value = viewer.wc;
    document.getElementById('wwSlider').value = viewer.ww;
  }
  renderFrame(frame);
}

function renderFrame(frame) {
  const canvas = document.getElementById('canvas');
  canvas.width = frame.cols;
  canvas.height = frame.rows;
  canvas.style.transform = `scale(${viewer.zoom})`;

  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(frame.cols, frame.rows);
  const out = imgData.data;
  const floats = frame.floats;
  const low = viewer.wc - viewer.ww / 2.0;
  const high = viewer.wc + viewer.ww / 2.0;
  const invRange = 255.0 / Math.max(1.0, high - low);

  for (let i = 0, p = 0; i < floats.length; i++, p += 4) {
    let v = (floats[i] - low) * invRange;
    if (v < 0) v = 0;
    else if (v > 255) v = 255;
    if (viewer.invert) v = 255 - v;
    const g = v | 0;
    out[p] = g;
    out[p + 1] = g;
    out[p + 2] = g;
    out[p + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  const pTags = viewer.study?.PatientMainDicomTags || {};
  const sTags = viewer.study?.MainDicomTags || {};
  document.getElementById('hudTL').innerHTML =
    `<div><strong>${esc(pTags.PatientName || 'Unknown')}</strong></div>` +
    `<div>MRN: ${esc(pTags.PatientID || '-')} | Sex: ${esc(pTags.PatientSex || '-')} | DOB: ${esc(pTags.PatientBirthDate || '-')}</div>`;
  document.getElementById('hudTR').innerHTML =
    `<div>Acc: <strong>${esc(sTags.AccessionNumber || '-')}</strong> | ${esc(frame.modality || '-')}</div>` +
    `<div>${esc(sTags.StudyDescription || '-')}</div>`;
  document.getElementById('hudBL').innerHTML =
    `<div>Slice ${viewer.idx + 1} / ${viewer.instances.length} (Loc ${esc(frame.tags?.SliceLocation ?? '0')})</div>` +
    `<div>WC: ${Math.round(viewer.wc)} | WW: ${Math.round(viewer.ww)} | Zoom: ${viewer.zoom.toFixed(2)}x${viewer.invert ? ' | INV' : ''}</div>`;
  document.getElementById('hudBR').innerHTML =
    `<div>__TITLE__</div><div style="font-size:10px;opacity:0.8;">${esc(viewer.studyUid)}</div>`;

  const tagsEl = document.getElementById('tagsList');
  tagsEl.innerHTML = Object.entries(frame.tags || {})
    .map(([k, v]) => `<div class="tag-row"><span class="tag-k">${esc(k)}</span><span class="tag-v">${esc(v)}</span></div>`)
    .join('');
}

function onWLInput() {
  viewer.wc = Number(document.getElementById('wcSlider').value);
  viewer.ww = Math.max(1, Number(document.getElementById('wwSlider').value));
  document.getElementById('presetSelect').value = 'auto';
  const inst = viewer.instances[viewer.idx];
  if (inst && viewer.cache.has(inst.ID)) renderFrame(viewer.cache.get(inst.ID));
}

function applyPreset(val) {
  if (val === 'auto') {
    viewer.wc = viewer.autoWc;
    viewer.ww = viewer.autoWw;
  } else {
    const [wc, ww] = val.split(',').map(Number);
    viewer.wc = wc;
    viewer.ww = ww;
  }
  document.getElementById('wcSlider').value = viewer.wc;
  document.getElementById('wwSlider').value = viewer.ww;
  const inst = viewer.instances[viewer.idx];
  if (inst && viewer.cache.has(inst.ID)) renderFrame(viewer.cache.get(inst.ID));
}

function toggleInvert() {
  viewer.invert = !viewer.invert;
  document.getElementById('invertBtn').classList.toggle('active', viewer.invert);
  const inst = viewer.instances[viewer.idx];
  if (inst && viewer.cache.has(inst.ID)) renderFrame(viewer.cache.get(inst.ID));
}

function setZoom(z) {
  viewer.zoom = Math.max(0.5, Math.min(3.0, z));
  const inst = viewer.instances[viewer.idx];
  if (inst && viewer.cache.has(inst.ID)) renderFrame(viewer.cache.get(inst.ID));
}

function resetView() {
  viewer.zoom = 1.0;
  viewer.invert = false;
  document.getElementById('invertBtn').classList.remove('active');
  applyPreset('auto');
}

function toggleTags() {
  const sb = document.getElementById('tagsSidebar');
  sb.classList.toggle('open');
  document.getElementById('tagsBtn').classList.toggle('active', sb.classList.contains('open'));
}

function toggleCine() {
  const btn = document.getElementById('cineBtn');
  if (viewer.cineTimer) {
    clearInterval(viewer.cineTimer);
    viewer.cineTimer = null;
    btn.textContent = 'Play';
    btn.classList.remove('active');
  } else {
    btn.textContent = 'Pause';
    btn.classList.add('active');
    viewer.cineTimer = setInterval(() => {
      if (!viewer.instances.length) return;
      goSlice((viewer.idx + 1) % viewer.instances.length);
    }, 350);
  }
}

document.getElementById('viewport').addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!viewer.instances.length) return;
  goSlice(viewer.idx + (e.deltaY > 0 ? 1 : -1));
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') goSlice(viewer.idx + 1);
  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') goSlice(viewer.idx - 1);
});

initViewer();
</script>
</body>
</html>
"""


def _extract_tags_dict(ds: pydicom.Dataset) -> dict:
    keys = [
        "PatientID",
        "PatientName",
        "PatientBirthDate",
        "PatientSex",
        "AccessionNumber",
        "Modality",
        "StudyDescription",
        "SeriesDescription",
        "BodyPartExamined",
        "StudyDate",
        "StudyTime",
        "InstanceNumber",
        "SliceLocation",
        "SliceThickness",
        "PixelSpacing",
        "Rows",
        "Columns",
        "WindowCenter",
        "WindowWidth",
        "StudyInstanceUID",
        "SeriesInstanceUID",
        "SOPInstanceUID",
        "SOPClassUID",
    ]
    out = {}
    for k in keys:
        if hasattr(ds, k):
            val = getattr(ds, k)
            out[k] = str(val)
    return out


def _parse_multipart_dicom_parts(content_type: str, body: bytes) -> list[bytes]:
    m = re.search(r'boundary="?([^";\s]+)"?', content_type or "", flags=re.IGNORECASE)
    if not m:
        return [body] if body else []
    boundary = m.group(1).encode("ascii", errors="ignore")
    delimiter = b"--" + boundary
    raw_parts = body.split(delimiter)
    dicom_parts: list[bytes] = []
    for part in raw_parts:
        part = part.lstrip(b"\r\n")
        if not part or part.startswith(b"--"):
            continue
        sep_idx = part.find(b"\r\n\r\n")
        sep_len = 4
        if sep_idx == -1:
            sep_idx = part.find(b"\n\n")
            sep_len = 2
        if sep_idx == -1:
            continue
        payload = part[sep_idx + sep_len :]
        if payload.endswith(b"\r\n"):
            payload = payload[:-2]
        elif payload.endswith(b"\n"):
            payload = payload[:-1]
        if payload:
            dicom_parts.append(payload)
    return dicom_parts


def make_handler(store: PacsStore):
    class OrthancHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args) -> None:
            return

        def _send_json(self, status: int, payload, extra_headers: list[tuple[str, str]] | None = None) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            if extra_headers:
                for k, v in extra_headers:
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _send_html(self, status: int, html: str) -> None:
            body = html.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_redirect(self, location: str) -> None:
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", location)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def _send_bytes(self, status: int, content_type: str, data: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _authenticated_user(self) -> str | None:
            if not store.registered_users:
                return "anonymous"
            auth_hdr = self.headers.get("Authorization", "")
            if auth_hdr.startswith("Basic "):
                try:
                    decoded = base64.b64decode(auth_hdr[6:].strip()).decode("utf-8")
                    user, pwd = decoded.split(":", 1)
                    if store.registered_users.get(user) == pwd:
                        return user
                except Exception:
                    pass
            cookie_hdr = self.headers.get("Cookie", "")
            if cookie_hdr:
                jar = SimpleCookie()
                try:
                    jar.load(cookie_hdr)
                    if "orthanc_session" in jar:
                        user = store.verify_session_token(jar["orthanc_session"].value)
                        if user:
                            return user
                except Exception:
                    pass
            return None

        @staticmethod
        def _is_browser_page_request(path: str) -> bool:
            return (
                path in ("/", "/ui", "/ui/", "/ui/app", "/ui/app/", "/ui/app/index.html")
                or path.startswith("/persistent-vision")
                or path.startswith("/stone-webviewer")
                or path.startswith("/ohif")
            )

        def _check_auth(self, path: str) -> str | None:
            user = self._authenticated_user()
            if user:
                return user
            if self._is_browser_page_request(path):
                next_q = urllib.parse.quote(self.path, safe="/")
                self._send_redirect(f"/login?next={next_q}")
                return None
            is_browser_fetch = bool(self.headers.get("Sec-Fetch-Mode"))
            extra = None if is_browser_fetch else [("WWW-Authenticate", f'Basic realm="{store.name}"')]
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"}, extra_headers=extra)
            return None

        def _read_body(self) -> bytes:
            length = int(self.headers.get("Content-Length", "0") or "0")
            return self.rfile.read(length) if length > 0 else b""

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/login":
                existing_user = self._authenticated_user()
                if existing_user:
                    raw_next = (qs.get("next") or ["/ui/app/"])[0]
                    safe_next = raw_next if (raw_next.startswith("/") and not raw_next.startswith("//")) else "/ui/app/"
                    self._send_redirect(safe_next)
                    return
                accent = "#7c3aed" if store.tier == "ARCHIVE" else "#059669"
                html = (
                    LOGIN_HTML.replace("__TITLE__", store.name)
                    .replace("__TIER__", store.tier)
                    .replace("__ACCENT__", accent)
                    .replace("__AET__", store.dicom_aet)
                    .replace("__HTTP_PORT__", str(store.http_port))
                    .replace("__DICOM_PORT__", str(store.dicom_port))
                )
                self._send_html(200, html)
                return

            if path == "/auth/me":
                user = self._authenticated_user()
                if not user:
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"authenticated": False})
                else:
                    self._send_json(200, {"authenticated": True, "username": user})
                return

            authed_user = self._check_auth(path)
            if not authed_user:
                return

            if path in ("/", "/ui", "/ui/", "/ui/app", "/ui/app/", "/ui/app/index.html"):
                accent = "#7c3aed" if store.tier == "ARCHIVE" else "#059669"
                html = (
                    EXPLORER_HTML.replace("__TITLE__", store.name)
                    .replace("__TIER__", store.tier)
                    .replace("__ACCENT__", accent)
                    .replace("__USER__", authed_user)
                )
                self._send_html(200, html)
                return

            if path in ("/persistent-vision", "/persistent-vision/", "/persistent-vision/index.html") or path.startswith("/stone-webviewer"):
                self._send_html(200, load_persistent_vision_html())
                return

            if path.startswith("/ohif"):
                html = (
                    VIEWER_HTML.replace("__TITLE__", store.name)
                    .replace("__TIER__", store.tier)
                    .replace("__VIEWER_MODE__", "OHIF Viewer (Canvas)")
                )
                self._send_html(200, html)
                return

            if path == "/system":
                self._send_json(
                    200,
                    {
                        "Name": store.name,
                        "DicomAet": store.dicom_aet,
                        "Version": "1.12.5-python",
                        "ApiVersion": 24,
                        "StorageCompression": store.storage_compression,
                        "DicomPort": store.dicom_port,
                        "HttpPort": store.http_port,
                        "PacsTier": store.tier,
                    },
                )
                return

            if path == "/statistics":
                self._send_json(200, store.get_statistics())
                return

            if path == "/peers":
                self._send_json(200, list(store.orthanc_peers.keys()))
                return

            if path == "/studies":
                expand = "expand" in qs or parsed.query == "expand"
                self._send_json(200, store.list_studies(expand=expand))
                return

            m = re.match(r"^/studies/([^/]+)$", path)
            if m:
                study = store.get_study(urllib.parse.unquote(m.group(1)))
                if not study:
                    self._send_json(404, {"error": "Study not found"})
                else:
                    self._send_json(200, study)
                return

            m = re.match(r"^/studies/([^/]+)/instances$", path)
            if m:
                instances = store.get_study_instances(urllib.parse.unquote(m.group(1)))
                if instances is None:
                    self._send_json(404, {"error": "Study not found"})
                else:
                    self._send_json(200, instances)
                return

            m = re.match(r"^/instances/([^/]+)/file$", path)
            if m:
                res = store.read_instance_bytes(urllib.parse.unquote(m.group(1)))
                if not res:
                    self._send_json(404, {"error": "Instance not found"})
                else:
                    raw, _ = res
                    self._send_bytes(200, "application/dicom", raw)
                return

            m = re.match(r"^/instances/([^/]+)/tags$", path)
            if m:
                res = store.read_instance_bytes(urllib.parse.unquote(m.group(1)))
                if not res:
                    self._send_json(404, {"error": "Instance not found"})
                else:
                    raw, _ = res
                    ds = pydicom.dcmread(BytesIO(raw), stop_before_pixels=True, force=True)
                    self._send_json(200, _extract_tags_dict(ds))
                return

            m = re.match(r"^/instances/([^/]+)/frame-raw$", path)
            if m:
                res = store.read_instance_bytes(urllib.parse.unquote(m.group(1)))
                if not res:
                    self._send_json(404, {"error": "Instance not found"})
                else:
                    raw, row = res
                    ds = pydicom.dcmread(BytesIO(raw), force=True)
                    arr = ds.pixel_array.astype(np.float32)
                    slope = _safe_float(getattr(ds, "RescaleSlope", 1.0), 1.0)
                    intercept = _safe_float(getattr(ds, "RescaleIntercept", 0.0), 0.0)
                    if slope != 1.0 or intercept != 0.0:
                        arr = arr * slope + intercept
                    min_val = float(arr.min())
                    max_val = float(arr.max())
                    wc = _safe_float(getattr(ds, "WindowCenter", (min_val + max_val) / 2.0), (min_val + max_val) / 2.0)
                    ww = max(1.0, _safe_float(getattr(ds, "WindowWidth", max(1.0, max_val - min_val)), max(1.0, max_val - min_val)))
                    b64 = base64.b64encode(arr.astype("<f4").tobytes()).decode("ascii")
                    self._send_json(
                        200,
                        {
                            "rows": int(arr.shape[0]),
                            "cols": int(arr.shape[1]),
                            "minVal": min_val,
                            "maxVal": max_val,
                            "windowCenter": wc,
                            "windowWidth": ww,
                            "modality": _safe_str(getattr(ds, "Modality", row["modality"])),
                            "instanceNumber": _safe_int(getattr(ds, "InstanceNumber", row["instance_number"]), 1),
                            "tags": _extract_tags_dict(ds),
                            "pixelsBase64Float32": b64,
                        },
                    )
                return

            if path == "/dicom-web/studies":
                studies = store.list_studies(expand=True)
                qido = []
                for s in studies:
                    qido.append(
                        {
                            "0020000D": {"vr": "UI", "Value": [s["MainDicomTags"]["StudyInstanceUID"]]},
                            "00080050": {"vr": "SH", "Value": [s["MainDicomTags"]["AccessionNumber"]]},
                            "00100020": {"vr": "LO", "Value": [s["PatientMainDicomTags"]["PatientID"]]},
                            "00100010": {"vr": "PN", "Value": [{"Alphabetic": s["PatientMainDicomTags"]["PatientName"]}]},
                            "00080061": {"vr": "CS", "Value": s["Modalities"]},
                        }
                    )
                self._send_json(200, qido)
                return

            m = re.match(r"^/ris-sync/study-status/(.+)$", path)
            if m:
                accession = urllib.parse.unquote(m.group(1)).strip()
                found = store.find_studies({"AccessionNumber": accession}, expand=True)
                if not found:
                    self._send_json(
                        200,
                        {
                            "available": False,
                            "tier": store.tier,
                            "accession": accession,
                            "orthancStudyId": None,
                            "studyInstanceUID": None,
                            "modality": None,
                            "instanceCount": 0,
                            "persistentViewerUrl": None,
                            "stoneViewerUrl": None,
                            "ohifViewerUrl": None,
                            "explorerUrl": None,
                        },
                    )
                    return
                st = found[0]
                uid = st["MainDicomTags"]["StudyInstanceUID"]
                base = f"http://localhost:{store.http_port}"
                pv_url = f"{base}/persistent-vision/index.html?study={urllib.parse.quote(uid)}"
                self._send_json(
                    200,
                    {
                        "available": True,
                        "tier": store.tier,
                        "accession": accession,
                        "orthancStudyId": st["ID"],
                        "studyInstanceUID": uid,
                        "modality": (st["Modalities"] or [""])[0],
                        "instanceCount": st["InstanceCount"],
                        "persistentViewerUrl": pv_url,
                        "stoneViewerUrl": pv_url,
                        "ohifViewerUrl": f"{base}/ohif/viewer?StudyInstanceUIDs={urllib.parse.quote(uid)}",
                        "explorerUrl": f"{base}/ui/app/#/studies/{urllib.parse.quote(st['ID'])}",
                    },
                )
                return

            if path == "/ris-sync/worklists":
                self._send_json(200, {"worklists": store.list_worklists()})
                return

            m = re.match(r"^/ris-sync/ai-insight/(.+)$", path)
            if m:
                study_uid = urllib.parse.unquote(m.group(1)).strip()
                if not study_uid:
                    self._send_json(200, {"status": "fallback"})
                    return
                try:
                    resp = requests.get(
                        f"{store.ris_base_url}/api/ai/study-insight/{urllib.parse.quote(study_uid)}",
                        auth=store.ris_service_auth,
                        timeout=2.5,
                    )
                    if resp.ok:
                        payload = resp.json()
                        if isinstance(payload, dict) and payload.get("status") == "available":
                            self._send_json(200, payload)
                            return
                except Exception:
                    pass
                self._send_json(200, {"status": "fallback"})
                return

            self._send_json(404, {"error": f"Unknown endpoint: {path}"})

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            raw_body = self._read_body()

            if path == "/auth/login":
                ct = self.headers.get("Content-Type", "")
                username = ""
                password = ""
                if "application/x-www-form-urlencoded" in ct:
                    form = urllib.parse.parse_qs(raw_body.decode("utf-8"))
                    username = (form.get("username") or [""])[0].strip()
                    password = (form.get("password") or [""])[0]
                else:
                    try:
                        payload = json.loads(raw_body.decode("utf-8") or "{}")
                        username = str(payload.get("username") or "").strip()
                        password = str(payload.get("password") or "")
                    except json.JSONDecodeError:
                        self._send_json(400, {"error": "Invalid login payload"})
                        return
                if not username or store.registered_users.get(username) != password:
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid username or password"})
                    return
                token = store.create_session_token(username)
                cookie = f"orthanc_session={token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400"
                self._send_json(
                    200,
                    {"ok": True, "username": username},
                    extra_headers=[("Set-Cookie", cookie)],
                )
                return

            if path == "/auth/logout":
                clear_cookie = "orthanc_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0"
                self._send_json(
                    200,
                    {"ok": True},
                    extra_headers=[("Set-Cookie", clear_cookie)],
                )
                return

            if not self._check_auth(path):
                return

            if path == "/tools/find":
                try:
                    payload = json.loads(raw_body.decode("utf-8") or "{}")
                except json.JSONDecodeError:
                    self._send_json(400, {"error": "Invalid JSON"})
                    return
                level = payload.get("Level", "Study")
                if level != "Study":
                    self._send_json(200, [])
                    return
                matches = store.find_studies(
                    payload.get("Query", {}) or {}, expand=bool(payload.get("Expand", False))
                )
                self._send_json(200, matches)
                return

            if path == "/instances":
                try:
                    res = store.store_dicom_bytes(raw_body, fire_webhook_delay=1.2)
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/dicom-web/studies":
                ct = self.headers.get("Content-Type", "")
                parts = _parse_multipart_dicom_parts(ct, raw_body)
                if not parts:
                    self._send_json(400, {"error": "No DICOM parts found in STOW-RS payload"})
                    return
                study_ids = set()
                stored = []
                for part in parts:
                    res = store.store_dicom_bytes(part, fire_webhook_delay=None)
                    study_ids.add(res["ParentStudy"])
                    stored.append(res["ID"])
                for sid in study_ids:
                    store.schedule_stable_webhook(sid, delay=0.0)
                self._send_json(
                    200,
                    {"StoredInstances": len(stored), "Studies": sorted(study_ids)},
                )
                return

            m = re.match(r"^/peers/([^/]+)/store$", path)
            if m:
                peer_name = urllib.parse.unquote(m.group(1))
                peer = store.orthanc_peers.get(peer_name)
                if not peer:
                    self._send_json(404, {"error": f"Unknown peer: {peer_name}"})
                    return
                try:
                    body_text = raw_body.decode("utf-8").strip()
                    if body_text.startswith("{"):
                        payload = json.loads(body_text)
                        resources = payload.get("Resources", [])
                    else:
                        resources = [body_text]
                except Exception:
                    self._send_json(400, {"error": "Invalid peer store payload"})
                    return

                peer_url = peer["Url"].rstrip("/")
                peer_auth = (peer.get("Username", ""), peer.get("Password", ""))
                sent_studies = 0
                sent_instances = 0

                for study_id in resources:
                    instances = store.get_study_instances(study_id)
                    if not instances:
                        continue
                    sent_studies += 1
                    for inst in instances:
                        read_res = store.read_instance_bytes(inst["ID"])
                        if not read_res:
                            continue
                        raw_dcm, _ = read_res
                        resp = requests.post(
                            f"{peer_url}/instances",
                            data=raw_dcm,
                            headers={"Content-Type": "application/dicom"},
                            auth=peer_auth,
                            timeout=15,
                        )
                        if not resp.ok:
                            self._send_json(
                                502,
                                {"error": f"Peer {peer_name} rejected instance {inst['ID']} (HTTP {resp.status_code})"},
                            )
                            return
                        sent_instances += 1

                    # Confirm study is indexed on peer with full instance count
                    verify_study = requests.get(
                        f"{peer_url}/studies/{urllib.parse.quote(study_id)}",
                        auth=peer_auth,
                        timeout=10,
                    )
                    if not verify_study.ok or verify_study.json().get("InstanceCount", 0) < len(instances):
                        self._send_json(
                            502,
                            {"error": f"Peer {peer_name} verification mismatch for study {study_id}"},
                        )
                        return

                self._send_json(
                    200,
                    {
                        "Peer": peer_name,
                        "StudiesSent": sent_studies,
                        "InstancesSent": sent_instances,
                        "Verified": True,
                    },
                )
                return

            if path == "/ris-sync/worklist":
                try:
                    payload = json.loads(raw_body.decode("utf-8") or "{}")
                    wl_path = store.write_worklist(payload)
                    self._send_json(200, {"ok": True, "path": str(wl_path)})
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/ris-sync/ingest-dicom":
                if not raw_body:
                    self._send_json(400, {"error": "Empty DICOM payload"})
                    return

                def _hdr(name: str) -> str:
                    return urllib.parse.unquote(self.headers.get(name, "") or "").strip()

                overrides = {
                    "patientId": _hdr("X-RIS-Patient-ID"),
                    "patientName": _hdr("X-RIS-Patient-Name"),
                    "patientBirthDate": _hdr("X-RIS-Patient-BirthDate"),
                    "patientSex": _hdr("X-RIS-Patient-Sex"),
                    "accessionNumber": _hdr("X-RIS-Accession-Number"),
                    "studyInstanceUID": _hdr("X-RIS-Study-UID"),
                    "studyDescription": _hdr("X-RIS-Study-Description"),
                    "modality": _hdr("X-RIS-Modality"),
                }
                suppress_wh = _hdr("X-RIS-Suppress-Webhook").lower() in ("1", "true", "yes")
                delay = None if suppress_wh else 1.2
                try:
                    res = store.store_dicom_bytes(
                        raw_body,
                        fire_webhook_delay=delay,
                        overrides=overrides if any(overrides.values()) else None,
                    )
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            self._send_json(404, {"error": f"Unknown endpoint: {path}"})

        def do_DELETE(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            if not self._check_auth(path):
                return

            m = re.match(r"^/studies/([^/]+)$", path)
            if m:
                study_id = urllib.parse.unquote(m.group(1))
                if not store.delete_study(study_id):
                    self._send_json(404, {"error": "Study not found"})
                else:
                    self._send_json(200, {"RemainingAncestor": None})
                return

            m = re.match(r"^/ris-sync/worklist/(.+)$", path)
            if m:
                acc = urllib.parse.unquote(m.group(1))
                deleted = store.delete_worklist(acc)
                self._send_json(200, {"ok": True, "deleted": deleted})
                return

            self._send_json(404, {"error": f"Unknown endpoint: {path}"})

    return OrthancHandler


def main() -> int:
    cfg = load_config()
    store = PacsStore(cfg)
    ae = start_dicom_server(store)
    httpd = ThreadingHTTPServer(("0.0.0.0", store.http_port), make_handler(store))

    stop_event = threading.Event()

    def _shutdown(signum, frame):
        if not stop_event.is_set():
            stop_event.set()
            threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    print(
        f"[{store.name}] Tier={store.tier} | AET={store.dicom_aet} | "
        f"DICOM=0.0.0.0:{store.dicom_port} | HTTP=http://127.0.0.1:{store.http_port}/ui/app/ | "
        f"Compression={'zlib' if store.storage_compression else 'OFF'}"
    )
    sys.stdout.flush()

    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()
        ae.shutdown()
        store.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
