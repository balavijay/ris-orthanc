#!/usr/bin/env python3
"""Synthetic DICOM / MWL seeder and verification CLI for Orthanc Active PACS."""

from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
import io
import os
from pathlib import Path
import re
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET
import zipfile

EXCEL_EPOCH = datetime(1899, 12, 30, tzinfo=timezone.utc)
DEFAULT_SHEET_NAME = "Radiology_Orders_Data"
PROJECT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_EXCEL_PATH = PROJECT_DIR.parent / "radiology_orders_synthetic_data_2.xlsx"
DEFAULT_WORKLIST_DIR = PROJECT_DIR / "worklists"

SLICE_COUNT_BY_MODALITY = {
    "MR": 8,
    "CT": 6,
    "PT": 6,
    "MG": 4,
    "US": 3,
    "CR": 2,
    "DX": 2,
}

SOP_CLASS_BY_MODALITY = {
    "CT": "1.2.840.10008.5.1.4.1.1.2",
    "MR": "1.2.840.10008.5.1.4.1.1.4",
    "US": "1.2.840.10008.5.1.4.1.1.6.1",
    "CR": "1.2.840.10008.5.1.4.1.1.1",
    "DX": "1.2.840.10008.5.1.4.1.1.1.1",
    "MG": "1.2.840.10008.5.1.4.1.1.1.2",
    "PT": "1.2.840.10008.5.1.4.1.1.128",
}

WINDOW_BY_MODALITY = {
    "CT": ("40", "400"),
    "MR": ("600", "1200"),
    "PT": ("500", "1000"),
    "US": ("128", "256"),
    "MG": ("2048", "4096"),
    "CR": ("2048", "4096"),
    "DX": ("2048", "4096"),
}

FALLBACK_ORDERS = [
    {
        "Record_ID": f"REC-FALLBACK-{i:04d}",
        "MRN": f"MRN900{i:04d}",
        "Legal_Family_Name": f"Patient{i}",
        "Legal_Given_Name": "Synthetic",
        "Date_of_Birth": 30000 + i * 200,
        "Administrative_Sex": "F" if i % 2 else "M",
        "Accession_Number": f"ACC-20261201-{i:03d}",
        "Requested_Procedure_ID": f"RP-{70000 + i}",
        "Requested_Procedure_Description": f"Synthetic {mod} Study {i}",
        "Modality": mod,
        "Body_Site": "Head" if mod in ("CT", "MR") else "Chest",
        "Order_Status": status,
        "Result_Status": res_status,
        "Order_DateTime": 46360.0 + i * 0.25,
        "Scheduled_DateTime": 46361.0 + i * 0.25,
        "Scheduled_Station_AE_Title": f"DAL_{mod}_01",
        "Scheduled_Procedure_Step_ID": f"SPS-{9000 + i}",
        "Study_Instance_UID": f"1.2.826.0.1.3680043.8.498.2026.{i}",
    }
    for i, (mod, status, res_status) in enumerate(
        [
            ("CT", "Completed", "Final"),
            ("MR", "Completed", "Final"),
            ("CR", "Completed", "Final"),
            ("US", "Completed", "Final"),
            ("PT", "Completed", "Final"),
            ("DX", "Completed", "Final"),
            ("MG", "Completed", "Final"),
            ("CT", "Completed", "Final"),
            ("MR", "Completed", "Final"),
            ("US", "Completed", "Final"),
            ("CT", "Completed", "Preliminary"),
            ("MR", "Completed", "Preliminary"),
            ("DX", "In Progress", "Pending"),
            ("US", "Scheduled", "Scheduled"),
            ("CT", "Cancelled", "Cancelled"),
        ],
        start=1,
    )
]


def excel_serial_to_dt(value) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day, tzinfo=timezone.utc)
    try:
        serial = float(value)
        return EXCEL_EPOCH + timedelta(days=serial)
    except (TypeError, ValueError):
        text = str(value).strip()
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d", "%Y%m%d"):
            try:
                return datetime.strptime(text[:19], fmt).replace(tzinfo=timezone.utc)
            except ValueError:
                continue
        return None


def _order_datetime_sort_key(value) -> float:
    if value is None or value == "":
        return 0.0
    if isinstance(value, datetime):
        dt_naive = value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value
        return (dt_naive - datetime(1899, 12, 30)).total_seconds() / 86400.0
    if isinstance(value, date):
        return (datetime(value.year, value.month, value.day) - datetime(1899, 12, 30)).total_seconds() / 86400.0
    try:
        return float(value)
    except (TypeError, ValueError):
        dt = excel_serial_to_dt(value)
        if dt is None:
            return 0.0
        dt_naive = dt.astimezone(timezone.utc).replace(tzinfo=None) if dt.tzinfo else dt
        return (dt_naive - datetime(1899, 12, 30)).total_seconds() / 86400.0


def format_dicom_date(value) -> str:
    dt = excel_serial_to_dt(value)
    return dt.strftime("%Y%m%d") if dt else "19800101"


def format_dicom_time(value) -> str:
    dt = excel_serial_to_dt(value)
    return dt.strftime("%H%M%S") if dt else "090000"


def _col_index_from_ref(ref: str) -> int:
    match = re.match(r"^([A-Z]+)", ref or "")
    if not match:
        return 0
    idx = 0
    for ch in match.group(1):
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def _load_xlsx_stdlib(xlsx_path: Path, sheet_name: str) -> list[dict]:
    ns_main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    ns_rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    ns = f"{{{ns_main}}}"

    with zipfile.ZipFile(xlsx_path) as zf:
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root:
                shared_strings.append(
                    "".join(t.text or "" for t in si.iter(f"{ns}t"))
                )

        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        rels_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        rid_to_target = {
            rel.attrib["Id"]: rel.attrib["Target"].lstrip("/")
            for rel in rels_root
        }

        target_path = None
        for sheet_el in wb_root.iter(f"{ns}sheet"):
            if sheet_el.attrib.get("name") == sheet_name:
                rid = sheet_el.attrib.get(f"{{{ns_rel}}}id")
                target = rid_to_target.get(rid, "xl/worksheets/sheet1.xml")
                target_path = target if target.startswith("xl/") else f"xl/{target}"
                break
        if not target_path:
            target_path = "xl/worksheets/sheet1.xml"

        ws_root = ET.fromstring(zf.read(target_path))
        raw_rows: list[list] = []
        for row_el in ws_root.iter(f"{ns}row"):
            cells: dict[int, object] = {}
            for cell_el in row_el.iter(f"{ns}c"):
                col_idx = _col_index_from_ref(cell_el.attrib.get("r", ""))
                cell_type = cell_el.attrib.get("t")
                if cell_type == "inlineStr":
                    is_el = cell_el.find(f"{ns}is")
                    val = (
                        "".join(t.text or "" for t in is_el.iter(f"{ns}t"))
                        if is_el is not None
                        else None
                    )
                else:
                    v_el = cell_el.find(f"{ns}v")
                    val = v_el.text if v_el is not None else None
                    if cell_type == "s" and val is not None:
                        val = shared_strings[int(val)]
                cells[col_idx] = val
            max_col = max(cells.keys()) if cells else -1
            raw_rows.append([cells.get(i) for i in range(max_col + 1)])

    if not raw_rows:
        return []
    headers = [str(h) if h is not None else f"col_{i}" for i, h in enumerate(raw_rows[0])]
    records = []
    for row in raw_rows[1:]:
        if not any(cell is not None and str(cell).strip() != "" for cell in row):
            continue
        padded = row + [None] * max(0, len(headers) - len(row))
        records.append(dict(zip(headers, padded)))
    return records


def load_orders(xlsx_path: Path, sheet_name: str = DEFAULT_SHEET_NAME) -> tuple[list[dict], str]:
    if not xlsx_path.exists():
        print(
            f"[WARN] Excel file not found at {xlsx_path}. Falling back to {len(FALLBACK_ORDERS)} built-in synthetic orders."
        )
        return [dict(r) for r in FALLBACK_ORDERS], "fallback-builtin"

    try:
        import openpyxl

        wb = openpyxl.load_workbook(xlsx_path, read_only=True, data_only=True)
        ws = wb[sheet_name] if sheet_name in wb.sheetnames else wb.active
        rows = list(ws.iter_rows(values_only=True))
        if not rows:
            return [], "openpyxl-empty"
        headers = [str(h) if h is not None else f"col_{i}" for i, h in enumerate(rows[0])]
        records = []
        for row in rows[1:]:
            if not any(cell is not None and str(cell).strip() != "" for cell in row):
                continue
            records.append(dict(zip(headers, row)))
        return records, f"openpyxl ({xlsx_path.name})"
    except ImportError:
        records = _load_xlsx_stdlib(xlsx_path, sheet_name)
        return records, f"stdlib-xlsx ({xlsx_path.name})"


def split_orders(records: list[dict]) -> dict[str, list[dict]]:
    """Apply the deterministic Archive/Active/MWL split across all RIS systems."""
    final_completed = [
        r
        for r in records
        if str(r.get("Order_Status", "")).strip() == "Completed"
        and str(r.get("Result_Status", "")).strip() == "Final"
    ]
    final_completed.sort(
        key=lambda r: (
            _order_datetime_sort_key(r.get("Order_DateTime")),
            str(r.get("Record_ID") or ""),
        )
    )
    archive_orders = final_completed[:10]
    archive_ids = {str(r.get("Record_ID")) for r in archive_orders}

    active_orders = [
        r
        for r in records
        if str(r.get("Record_ID")) not in archive_ids
        and str(r.get("Order_Status", "")).strip() in ("Completed", "In Progress")
    ]
    mwl_orders = [
        r
        for r in records
        if str(r.get("Order_Status", "")).strip() in ("Scheduled", "In Progress")
    ]
    none_orders = [
        r
        for r in records
        if str(r.get("Record_ID")) not in archive_ids
        and str(r.get("Order_Status", "")).strip() not in ("Completed", "In Progress")
    ]

    return {
        "archive": archive_orders,
        "active": active_orders,
        "all": archive_orders + active_orders,
        "mwl": mwl_orders,
        "none": none_orders,
    }


def _slice_count_for(modality: str) -> int:
    return SLICE_COUNT_BY_MODALITY.get((modality or "").upper(), 4)


def _generate_phantom_pixels(modality: str, slice_idx: int, total_slices: int, seed_num: int):
    import numpy as np

    size = 256
    y, x = np.ogrid[:size, :size]
    cx, cy = size / 2.0, size / 2.0
    z_norm = (slice_idx + 1) / max(total_slices, 1)

    img = np.zeros((size, size), dtype=np.uint16)

    # Outer body / skull / breast contour
    rx = 95 - abs(z_norm - 0.5) * 28
    ry = 78 - abs(z_norm - 0.5) * 20
    body_mask = ((x - cx) / max(rx, 20)) ** 2 + ((y - cy) / max(ry, 20)) ** 2 <= 1.0

    # Soft tissue radial gradient
    dist = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    gradient = np.clip(900 - dist * 3.5 + (slice_idx * 25), 150, 1200).astype(np.uint16)
    img[body_mask] = gradient[body_mask]

    mod = (modality or "CT").upper()
    if mod in ("CT", "MR", "PT"):
        # High-intensity cortical bone / spine ellipse
        spine_y = cy + ry * 0.52
        spine_mask = ((x - cx) / 14.0) ** 2 + ((y - spine_y) / 11.0) ** 2 <= 1.0
        img[spine_mask] = 2400 if mod == "CT" else 1600

        # Bilateral dark/bright organ structures (lungs / ventricles)
        lung_r = 24 + int(6 * np.sin(z_norm * np.pi))
        left_organ = ((x - (cx - 34)) ** 2 + (y - (cy - 6)) ** 2) <= lung_r**2
        right_organ = ((x - (cx + 34)) ** 2 + (y - (cy - 6)) ** 2) <= lung_r**2
        organ_val = 120 if mod == "CT" else 1350
        img[left_organ] = organ_val
        img[right_organ] = organ_val

        # Central heart / mediastinum or subtle lesion shifting by slice
        lesion_x = cx + ((seed_num % 5) - 2) * 10
        lesion_y = cy - 12 + (slice_idx - total_slices / 2.0) * 4
        lesion_mask = ((x - lesion_x) ** 2 + (y - lesion_y) ** 2) <= 10**2
        img[lesion_mask] = 1950 if mod == "PT" else 1450
    elif mod in ("US", "MG"):
        # Fan / glandular texture + focal cyst/calcification
        fan_mask = ((x - cx) ** 2 + (y - 30) ** 2) <= (175**2)
        img[fan_mask & body_mask] = (img[fan_mask & body_mask] + 350).astype(np.uint16)
        focal = ((x - (cx + 18)) ** 2 + (y - (cy + 10 - slice_idx * 8)) ** 2) <= 12**2
        img[focal] = 2600 if mod == "MG" else 220
    else:
        # CR / DX projection chest/bone silhouette
        rib_y = np.sin((y - 40) / 8.0) > 0.35
        thorax = ((x - cx) / 75.0) ** 2 + ((y - cy) / 85.0) ** 2 <= 1.0
        img[thorax & rib_y] = 2100
        img[thorax & (np.abs(x - cx) <= 10)] = 2600

    # Deterministic slice-index border fiducial marker
    bar_w = min(220, 20 + (slice_idx + 1) * 20)
    img[12:18, 18 : 18 + bar_w] = 3000
    return img


def build_study_datasets(order: dict):
    from pydicom.dataset import FileDataset, FileMetaDataset
    from pydicom.uid import ExplicitVRLittleEndian, generate_uid

    modality = (order.get("Modality") or "CT").strip().upper()
    total_slices = _slice_count_for(modality)
    study_uid = (order.get("Study_Instance_UID") or "").strip() or generate_uid()
    series_uid = generate_uid()
    sop_class = SOP_CLASS_BY_MODALITY.get(modality, "1.2.840.10008.5.1.4.1.1.2")
    wc, ww = WINDOW_BY_MODALITY.get(modality, ("40", "400"))

    study_dt = order.get("Performed_Start_DateTime") or order.get("Scheduled_DateTime") or order.get("Order_DateTime")
    study_date = format_dicom_date(study_dt)
    study_time = format_dicom_time(study_dt)
    dob = format_dicom_date(order.get("Date_of_Birth"))
    family = (order.get("Legal_Family_Name") or "Doe").strip()
    given = (order.get("Legal_Given_Name") or "Jane").strip()
    patient_name = f"{family}^{given}"
    sex = (order.get("Administrative_Sex") or "O").strip()[:1].upper()

    record_id = str(order.get("Record_ID") or "0")
    seed_num = sum(ord(ch) for ch in record_id)

    datasets = []
    for idx in range(total_slices):
        sop_uid = generate_uid()
        file_meta = FileMetaDataset()
        file_meta.MediaStorageSOPClassUID = sop_class
        file_meta.MediaStorageSOPInstanceUID = sop_uid
        file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        file_meta.ImplementationClassUID = "1.2.826.0.1.3680043.8.498.1"

        ds = FileDataset(None, {}, file_meta=file_meta, preamble=b"\0" * 128)
        ds.is_little_endian = True
        ds.is_implicit_VR = False
        ds.SpecificCharacterSet = "ISO_IR 100"

        ds.PatientID = str(order.get("MRN") or "")
        ds.PatientName = patient_name
        ds.PatientBirthDate = dob
        ds.PatientSex = sex
        ds.AccessionNumber = str(order.get("Accession_Number") or "")
        ds.Modality = modality
        ds.StudyDescription = str(order.get("Requested_Procedure_Description") or f"{modality} Study")
        ds.SeriesDescription = f"{modality} Axial Synthetic Series"
        ds.BodyPartExamined = str(order.get("Body_Site") or "CHEST").upper()

        ds.StudyInstanceUID = study_uid
        ds.SeriesInstanceUID = series_uid
        ds.SOPInstanceUID = sop_uid
        ds.SOPClassUID = sop_class

        ds.StudyDate = study_date
        ds.StudyTime = study_time
        ds.SeriesDate = study_date
        ds.SeriesTime = study_time
        ds.ContentDate = study_date
        ds.ContentTime = study_time

        ds.SeriesNumber = 1
        ds.InstanceNumber = idx + 1
        ds.PixelSpacing = [0.75, 0.75]
        ds.SliceThickness = 2.5
        ds.SliceLocation = float(idx * 2.5)
        ds.ImagePositionPatient = [0.0, 0.0, float(idx * 2.5)]
        ds.ImageOrientationPatient = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
        ds.WindowCenter = wc
        ds.WindowWidth = ww

        pixels = _generate_phantom_pixels(modality, idx, total_slices, seed_num)
        ds.Rows, ds.Columns = pixels.shape
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 12
        ds.HighBit = 11
        ds.PixelRepresentation = 0
        ds.PixelData = pixels.tobytes()

        datasets.append(ds)
    return datasets


def build_worklist_dataset(order: dict):
    from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
    from pydicom.sequence import Sequence
    from pydicom.uid import ExplicitVRLittleEndian, generate_uid

    sop_uid = generate_uid()
    file_meta = FileMetaDataset()
    file_meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.31"
    file_meta.MediaStorageSOPInstanceUID = sop_uid
    file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    file_meta.ImplementationClassUID = "1.2.826.0.1.3680043.8.498.1"

    ds = FileDataset(None, {}, file_meta=file_meta, preamble=b"\0" * 128)
    ds.is_little_endian = True
    ds.is_implicit_VR = False
    ds.SpecificCharacterSet = "ISO_IR 100"

    family = (order.get("Legal_Family_Name") or "Doe").strip()
    given = (order.get("Legal_Given_Name") or "Jane").strip()
    ds.PatientID = str(order.get("MRN") or "")
    ds.PatientName = f"{family}^{given}"
    ds.PatientBirthDate = format_dicom_date(order.get("Date_of_Birth"))
    ds.PatientSex = (order.get("Administrative_Sex") or "O").strip()[:1].upper()

    ds.AccessionNumber = str(order.get("Accession_Number") or "")
    ds.RequestedProcedureID = str(order.get("Requested_Procedure_ID") or "")
    ds.RequestedProcedureDescription = str(
        order.get("Requested_Procedure_Description") or ""
    )
    ds.StudyInstanceUID = (order.get("Study_Instance_UID") or "").strip() or generate_uid()

    sps = Dataset()
    sps.Modality = (order.get("Modality") or "OT").strip().upper()
    sps.ScheduledStationAETitle = str(order.get("Scheduled_Station_AE_Title") or "")
    sps.ScheduledProcedureStepStartDate = format_dicom_date(order.get("Scheduled_DateTime"))
    sps.ScheduledProcedureStepStartTime = format_dicom_time(order.get("Scheduled_DateTime"))
    sps.ScheduledProcedureStepDescription = str(
        order.get("Requested_Procedure_Description") or ""
    )
    sps.ScheduledProcedureStepID = str(order.get("Scheduled_Procedure_Step_ID") or "")
    ds.ScheduledProcedureStepSequence = Sequence([sps])
    return ds


def dataset_to_bytes(ds) -> bytes:
    buf = io.BytesIO()
    ds.save_as(buf, write_like_original=False)
    return buf.getvalue()


def upload_study_stow(datasets: list, args) -> None:
    import requests

    boundary = f"dicom_boundary_{uuid.uuid4().hex}"
    parts: list[bytes] = []
    for ds in datasets:
        payload = dataset_to_bytes(ds)
        header = (
            f"--{boundary}\r\n"
            f"Content-Type: application/dicom\r\n"
            f"\r\n"
        ).encode("ascii")
        parts.append(header + payload + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("ascii"))
    body = b"".join(parts)

    url = f"http://{args.host}:{args.http_port}/dicom-web/studies"
    headers = {
        "Content-Type": f'multipart/related; type="application/dicom"; boundary={boundary}',
        "Accept": "application/dicom+json",
    }
    resp = requests.post(
        url,
        data=body,
        headers=headers,
        auth=(args.user, args.password),
        timeout=30,
    )
    if resp.status_code not in (200, 202):
        raise RuntimeError(f"STOW-RS failed ({resp.status_code}): {resp.text[:250]}")


def upload_study_cstore(datasets: list, args) -> None:
    from pynetdicom import AE, StoragePresentationContexts

    ae = AE(ae_title="SYNTH_SEEDER")
    for cx in StoragePresentationContexts:
        ae.add_requested_context(cx.abstract_syntax)
    assoc = ae.associate(args.host, args.dicom_port, ae_title=args.aet)
    if not assoc.is_established:
        raise RuntimeError(
            f"C-STORE association failed to {args.host}:{args.dicom_port} (AET={args.aet})"
        )
    try:
        for ds in datasets:
            status = assoc.send_c_store(ds)
            if not status or status.Status != 0x0000:
                code = hex(status.Status) if status else "None"
                raise RuntimeError(f"C-STORE failed with status {code}")
    finally:
        assoc.release()


def run_c_echo(args) -> bool:
    from pynetdicom import AE
    from pynetdicom.sop_class import Verification

    ae = AE(ae_title="RIS_ECHO_SCU")
    ae.add_requested_context(Verification)
    assoc = ae.associate(args.host, args.dicom_port, ae_title=args.aet)
    if not assoc.is_established:
        print(f"[FAIL] C-ECHO association rejected by {args.host}:{args.dicom_port} (AET={args.aet})")
        return False
    try:
        status = assoc.send_c_echo()
        ok = bool(status and status.Status == 0x0000)
        code = hex(status.Status) if status else "None"
        print(f"[{'OK' if ok else 'FAIL'}] C-ECHO -> {args.aet}@{args.host}:{args.dicom_port} status={code}")
        return ok
    finally:
        assoc.release()


def run_find_mwl(args) -> int:
    from pydicom.dataset import Dataset
    from pynetdicom import AE
    from pynetdicom.sop_class import ModalityWorklistInformationFind

    ae = AE(ae_title="RIS_MWL_SCU")
    ae.add_requested_context(ModalityWorklistInformationFind)

    query = Dataset()
    query.PatientName = ""
    query.PatientID = ""
    query.AccessionNumber = ""
    query.RequestedProcedureDescription = ""
    sps = Dataset()
    sps.Modality = ""
    sps.ScheduledStationAETitle = ""
    sps.ScheduledProcedureStepStartDate = ""
    sps.ScheduledProcedureStepStartTime = ""
    sps.ScheduledProcedureStepID = ""
    query.ScheduledProcedureStepSequence = [sps]

    assoc = ae.associate(args.host, args.dicom_port, ae_title=args.aet)
    if not assoc.is_established:
        print(f"[FAIL] C-FIND MWL association rejected by {args.host}:{args.dicom_port} (AET={args.aet})")
        return 1

    rows = []
    try:
        responses = assoc.send_c_find(query, ModalityWorklistInformationFind)
        for status, identifier in responses:
            if status and status.Status in (0xFF00, 0xFF01) and identifier is not None:
                sps_seq = getattr(identifier, "ScheduledProcedureStepSequence", [])
                sps_item = sps_seq[0] if sps_seq else Dataset()
                rows.append(
                    (
                        str(getattr(identifier, "AccessionNumber", "")),
                        str(getattr(identifier, "PatientID", "")),
                        str(getattr(identifier, "PatientName", "")),
                        str(getattr(sps_item, "Modality", "")),
                        str(getattr(sps_item, "ScheduledStationAETitle", "")),
                        str(getattr(sps_item, "ScheduledProcedureStepStartDate", "")),
                        str(getattr(identifier, "RequestedProcedureDescription", "")),
                    )
                )
    finally:
        assoc.release()

    print(f"\nMWL C-FIND Results ({len(rows)} items from {args.aet}@{args.host}:{args.dicom_port}):")
    header = f"{'Accession':<18} {'PatientID':<12} {'PatientName':<22} {'Mod':<5} {'StationAET':<14} {'Date':<10} {'Procedure'}"
    print(header)
    print("-" * len(header))
    for r in rows:
        print(f"{r[0]:<18} {r[1]:<12} {r[2]:<22} {r[3]:<5} {r[4]:<14} {r[5]:<10} {r[6]}")
    return 0


def print_dry_run_plan(splits: dict[str, list[dict]], args, source_label: str) -> None:
    target_studies = splits[args.split]
    print(f"=== Dry-Run Plan ({args.aet} | split={args.split} | source={source_label}) ===")
    print(
        f"Counts: ARCHIVE={len(splits['archive'])}, ACTIVE={len(splits['active'])}, "
        f"SELECTED={len(target_studies)}, MWL={len(splits['mwl'])}, NONE={len(splits['none'])}"
    )
    print("\nARCHIVE (10 earliest Completed+Final):")
    for o in splits["archive"]:
        print(
            f"  {o['Record_ID']} | {o['Accession_Number']} | {o['Modality']} | "
            f"slices={_slice_count_for(o['Modality'])} | Order_DateTime={o['Order_DateTime']}"
        )

    print(f"\nSelected Studies for Seeding ({len(target_studies)} orders, split={args.split}):")
    for o in target_studies:
        print(
            f"  {o['Record_ID']} | {o['Accession_Number']} | {o['Modality']} | "
            f"status={o['Order_Status']}/{o['Result_Status']} | slices={_slice_count_for(o['Modality'])}"
        )

    print(f"\nMWL Worklist Orders ({len(splits['mwl'])} Scheduled/In Progress orders):")
    for o in splits["mwl"]:
        print(
            f"  {o['Record_ID']} | {o['Accession_Number']} | {o['Modality']} | "
            f"AET={o.get('Scheduled_Station_AE_Title')} | status={o['Order_Status']}"
        )

    # Verify DICOM / MWL generation in a temp dir if pydicom & numpy are installed
    try:
        import numpy  # noqa: F401
        import pydicom  # noqa: F401

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            sample_study = target_studies[0] if target_studies else splits["all"][0]
            ds_list = build_study_datasets(sample_study)
            dcm_file = tmp_path / f"{sample_study['Accession_Number']}_slice1.dcm"
            ds_list[0].save_as(dcm_file, write_like_original=False)

            wl_verified = 0
            if splits["mwl"]:
                wl_ds = build_worklist_dataset(splits["mwl"][0])
                wl_file = tmp_path / f"{splits['mwl'][0]['Accession_Number']}.wl"
                wl_ds.save_as(wl_file, write_like_original=False)
                wl_verified = wl_file.stat().st_size

            print(
                f"\n[Dry-Run DICOM Check] Generated {len(ds_list)} slices for {sample_study['Accession_Number']} "
                f"(slice1={dcm_file.stat().st_size} bytes) and sample MWL ({wl_verified} bytes) in temp dir."
            )
    except ImportError as exc:
        print(
            f"\n[Dry-Run Plan Only] Optional DICOM generation check skipped ({exc}). "
            f"Install scripts/requirements.txt to generate and upload real DICOM/MWL files."
        )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Seed synthetic DICOM studies and MWL files into Orthanc Active PACS."
    )
    parser.add_argument("--seed-studies", action="store_true", help="Generate and upload synthetic DICOM studies")
    parser.add_argument("--seed-mwl", action="store_true", help="Generate .wl MWL files in ./worklists/")
    parser.add_argument("--echo", action="store_true", help="Run DICOM C-ECHO check")
    parser.add_argument("--find-mwl", action="store_true", help="Run DICOM C-FIND against Modality Worklist")
    parser.add_argument(
        "--split",
        choices=["active", "all", "archive"],
        default="active",
        help="Study split to seed (default: active)",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print split & seeding plan without calling Orthanc")
    parser.add_argument("--host", default="localhost")
    parser.add_argument("--http-port", type=int, default=8042)
    parser.add_argument("--dicom-port", type=int, default=4242)
    parser.add_argument("--aet", default="ORTHANC_ACTIVE")
    parser.add_argument("--user", default="ris_service")
    parser.add_argument("--password", default="RisSync@123")
    parser.add_argument("--xlsx", type=Path, default=DEFAULT_EXCEL_PATH)
    parser.add_argument("--transport", choices=["stow", "cstore"], default="stow")
    parser.add_argument("--worklist-dir", type=Path, default=DEFAULT_WORKLIST_DIR)
    args = parser.parse_args()

    if not any([args.seed_studies, args.seed_mwl, args.echo, args.find_mwl, args.dry_run]):
        parser.print_help()
        return 0

    records, source_label = load_orders(args.xlsx)
    splits = split_orders(records)

    if args.dry_run:
        print_dry_run_plan(splits, args, source_label)
        return 0

    if args.echo:
        if not run_c_echo(args):
            return 1

    if args.seed_mwl:
        args.worklist_dir.mkdir(parents=True, exist_ok=True)
        for order in splits["mwl"]:
            accession = re.sub(r"[^A-Za-z0-9_.-]", "_", str(order.get("Accession_Number") or "UNKNOWN"))
            wl_ds = build_worklist_dataset(order)
            wl_path = args.worklist_dir / f"{accession}.wl"
            wl_ds.save_as(wl_path, write_like_original=False)
            print(f"[MWL] Wrote {wl_path}")
        print(f"[OK] Seeded {len(splits['mwl'])} MWL .wl files into {args.worklist_dir}")

    if args.seed_studies:
        target_orders = splits[args.split]
        total_slices = 0
        for idx, order in enumerate(target_orders, start=1):
            datasets = build_study_datasets(order)
            if args.transport == "cstore":
                upload_study_cstore(datasets, args)
            else:
                upload_study_stow(datasets, args)
            total_slices += len(datasets)
            print(
                f"[{idx}/{len(target_orders)}] Uploaded {order['Accession_Number']} "
                f"({order['Modality']}, {len(datasets)} slices) via {args.transport.upper()}"
            )
        print(f"[OK] Seeded {len(target_orders)} studies ({total_slices} total slices) to {args.aet}")

    if args.find_mwl:
        return run_find_mwl(args)

    return 0


if __name__ == "__main__":
    sys.exit(main())
