#!/usr/bin/env python3
"""Synthetic DICOM & Modality Worklist seeder for Orthanc Archive PACS.

Implements the deterministic Archive/Active/None split from
`radiology_orders_synthetic_data_2.xlsx` (sheet `Radiology_Orders_Data`),
with built-in fallback orders and stdlib XLSX parsing so `--dry-run` works
even in minimal Python environments without third-party dependencies.
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
import os
from pathlib import Path
import sys
import uuid
import xml.etree.ElementTree as ET
import zipfile


DEFAULT_XLSX_PATH = (
    Path(__file__).resolve().parent.parent.parent / "radiology_orders_synthetic_data_2.xlsx"
)
DEFAULT_WORKLIST_DIR = Path(__file__).resolve().parent.parent / "worklists"
SHEET_NAME = "Radiology_Orders_Data"

SLICE_COUNTS_BY_MODALITY = {
    "CT": 6,
    "MR": 6,
    "PT": 6,
    "US": 3,
    "MG": 3,
    "CR": 2,
    "DX": 2,
}

SOP_CLASS_BY_MODALITY = {
    "CT": "1.2.840.10008.5.1.4.1.1.2",       # CT Image Storage
    "MR": "1.2.840.10008.5.1.4.1.1.4",       # MR Image Storage
    "US": "1.2.840.10008.5.1.4.1.1.6.1",     # Ultrasound Image Storage
    "CR": "1.2.840.10008.5.1.4.1.1.1",       # Computed Radiography Image Storage
    "DX": "1.2.840.10008.5.1.4.1.1.1.1",     # Digital X-Ray Image Storage - For Presentation
    "MG": "1.2.840.10008.5.1.4.1.1.1.2",     # Digital Mammography X-Ray Image Storage
    "PT": "1.2.840.10008.5.1.4.1.1.128",     # Positron Emission Tomography Image Storage
}

FALLBACK_ORDERS = [
    {
        "Record_ID": f"REC-FALLBACK-{i:04d}",
        "MRN": f"MRN900{i:04d}",
        "Legal_Family_Name": family,
        "Legal_Given_Name": given,
        "Date_of_Birth": str(28000 + i * 365),
        "Administrative_Sex": sex,
        "Accession_Number": f"ACC-20261201-{i:03d}",
        "Requested_Procedure_ID": f"RP-{70000 + i}",
        "Requested_Procedure_Description": desc,
        "Modality": mod,
        "Body_Site": body,
        "Order_Status": status,
        "Result_Status": res_status,
        "Order_DateTime": str(46358.0 + i * 0.25),
        "Scheduled_DateTime": str(46359.0 + i * 0.25),
        "Scheduled_Station_AE_Title": aet,
        "Scheduled_Procedure_Step_ID": f"SPS-{9000 + i}",
        "Study_Instance_UID": f"1.2.840.113619.2.55.3.999999.{i}",
    }
    for i, (family, given, sex, mod, body, desc, status, res_status, aet) in enumerate(
        [
            ("Vance", "Elena", "F", "US", "Abdomen", "US Abdomen Complete", "Completed", "Final", "PLN_US_01"),
            ("Mercer", "Julian", "M", "CR", "Chest", "CR Chest 2 Views", "Completed", "Final", "FTW_CR_PORT2"),
            ("Okafor", "Nadia", "F", "DX", "Knee", "DX Knee Left 3 Views", "Completed", "Final", "DAL_DX_03"),
            ("Kowalski", "Tomasz", "M", "MR", "Brain", "MRI Brain w/o Contrast", "Completed", "Final", "DAL_MR_02"),
            ("Patel", "Priya", "F", "US", "Pelvis", "US Pelvis Complete", "Completed", "Final", "DAL_US_01"),
            ("Chen", "Marcus", "M", "CT", "Chest", "CT Chest w/ Contrast", "Completed", "Final", "DAL_CT_ED1"),
            ("Alvarez", "Sofia", "F", "MG", "Breast", "Screening Mammography", "Completed", "Final", "DAL_MG_01"),
            ("Brooks", "Devon", "M", "MR", "Spine", "MRI Lumbar Spine w/o", "Completed", "Final", "PLN_MR_01"),
            ("Kim", "Hannah", "F", "DX", "Wrist", "DX Right Wrist", "Completed", "Final", "FTW_DX_01"),
            ("Singh", "Rohan", "M", "PT", "Whole Body", "PET/CT Skull Base to Thigh", "Completed", "Final", "DAL_PT_01"),
            ("Lopez", "Camila", "F", "CT", "Abdomen", "CT Abdomen/Pelvis w/ Contrast", "Completed", "Final", "FTW_CT_02"),
            ("Wright", "Caleb", "M", "MR", "Shoulder", "MRI Right Shoulder", "Completed", "Preliminary", "DAL_MR_01"),
            ("Nguyen", "Linh", "F", "CT", "Head", "CT Head w/o Contrast", "In Progress", "Pending", "DAL_CT_ED1"),
            ("Foster", "owen", "M", "MR", "Brain", "MRI Brain w/ Contrast", "Scheduled", "Pending", "DAL_MR_02"),
            ("Grant", "Claire", "F", "US", "Thyroid", "US Thyroid", "Cancelled", "Cancelled", "PLN_US_01"),
        ],
        start=1,
    )
]


def excel_serial_to_datetime(value) -> datetime:
    """Convert an Excel serial date/time float (or ISO string) into a Python datetime."""
    if value is None or value == "":
        return datetime(2026, 12, 10, 9, 0, 0)
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day)
    text = str(value).strip()
    try:
        serial = float(text)
        return datetime(1899, 12, 30) + timedelta(days=serial)
    except ValueError:
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
            try:
                return datetime.strptime(text[:19], fmt)
            except ValueError:
                continue
        return datetime(2026, 12, 10, 9, 0, 0)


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
        dt = excel_serial_to_datetime(value)
        return (dt - datetime(1899, 12, 30)).total_seconds() / 86400.0


def excel_serial_to_dicom_date(value) -> str:
    return excel_serial_to_datetime(value).strftime("%Y%m%d")


def excel_serial_to_dicom_time(value) -> str:
    return excel_serial_to_datetime(value).strftime("%H%M%S")


def _load_xlsx_with_stdlib(xlsx_path: Path, sheet_name: str) -> list[dict]:
    """Read an XLSX sheet using Python stdlib only (used if openpyxl is absent)."""
    main_ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

    with zipfile.ZipFile(xlsx_path, "r") as zf:
        wb_xml = ET.fromstring(zf.read("xl/workbook.xml"))
        rels_xml = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))

        rel_map = {
            rel.attrib["Id"]: rel.attrib["Target"]
            for rel in rels_xml
            if "Id" in rel.attrib and "Target" in rel.attrib
        }

        target_sheet_path = None
        for sheet in wb_xml.iter(f"{{{main_ns}}}sheet"):
            if sheet.attrib.get("name") == sheet_name:
                rid = sheet.attrib.get(f"{{{rel_ns}}}id")
                if rid and rid in rel_map:
                    target = rel_map[rid].lstrip("/")
                    target_sheet_path = target if target.startswith("xl/") else f"xl/{target}"
                break

        if not target_sheet_path:
            target_sheet_path = "xl/worksheets/sheet1.xml"

        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.findall(f"{{{main_ns}}}si"):
                shared_strings.append(
                    "".join(t.text or "" for t in si.iter(f"{{{main_ns}}}t"))
                )

        sheet_xml = ET.fromstring(zf.read(target_sheet_path))
        rows: list[list[str | None]] = []
        for row_el in sheet_xml.findall(f".//{{{main_ns}}}row"):
            row_vals: list[str | None] = []
            for cell in row_el.findall(f"{{{main_ns}}}c"):
                cell_type = cell.attrib.get("t")
                v_el = cell.find(f"{{{main_ns}}}v")
                is_el = cell.find(f"{{{main_ns}}}is")
                if cell_type == "inlineStr" and is_el is not None:
                    val = "".join(t.text or "" for t in is_el.iter(f"{{{main_ns}}}t"))
                elif cell_type == "s" and v_el is not None and v_el.text is not None:
                    val = shared_strings[int(v_el.text)]
                elif v_el is not None:
                    val = v_el.text
                else:
                    val = None
                row_vals.append(val)
            rows.append(row_vals)

    if not rows:
        return []
    headers = [str(h) if h is not None else f"col_{idx}" for idx, h in enumerate(rows[0])]
    return [dict(zip(headers, r)) for r in rows[1:] if any(v is not None for v in r)]


def load_orders(xlsx_path: Path) -> tuple[list[dict], str]:
    """Load orders from Excel (openpyxl -> stdlib fallback) or built-in synthetic fallback."""
    if not xlsx_path.exists():
        return [dict(row) for row in FALLBACK_ORDERS], "built-in-fallback"

    try:
        import openpyxl  # type: ignore

        wb = openpyxl.load_workbook(xlsx_path, data_only=True)
        ws = wb[SHEET_NAME] if SHEET_NAME in wb.sheetnames else wb.active
        raw_rows = list(ws.iter_rows(values_only=True))
        if not raw_rows:
            return [], f"openpyxl:{xlsx_path}"
        headers = [str(h) for h in raw_rows[0]]
        orders = [
            dict(zip(headers, row))
            for row in raw_rows[1:]
            if any(cell is not None for cell in row)
        ]
        return orders, f"openpyxl:{xlsx_path}"
    except ImportError:
        return _load_xlsx_with_stdlib(xlsx_path, SHEET_NAME), f"stdlib-xlsx:{xlsx_path}"


def _order_sort_key(order: dict) -> tuple[float, str]:
    dt_val = _order_datetime_sort_key(order.get("Order_DateTime"))
    return (dt_val, str(order.get("Record_ID") or ""))


def classify_orders(orders: list[dict]) -> dict[str, list[dict]]:
    """Apply the deterministic Archive / Active / None split across all systems.

    1. Filter Order_Status == 'Completed' and Result_Status == 'Final'.
    2. Sort ascending by (Order_DateTime serial, Record_ID).
    3. Earliest 10 rows -> ARCHIVE.
    4. Remaining rows with Order_Status in ('Completed', 'In Progress') -> ACTIVE.
    5. All remaining rows (Scheduled, Cancelled, etc.) -> NONE.
    """
    final_completed = sorted(
        [
            o
            for o in orders
            if str(o.get("Order_Status", "")).strip() == "Completed"
            and str(o.get("Result_Status", "")).strip() == "Final"
        ],
        key=_order_sort_key,
    )

    archive_orders = final_completed[:10]
    archive_ids = {str(o.get("Record_ID")) for o in archive_orders}

    active_orders = [
        o
        for o in orders
        if str(o.get("Record_ID")) not in archive_ids
        and str(o.get("Order_Status", "")).strip() in ("Completed", "In Progress")
    ]
    active_ids = {str(o.get("Record_ID")) for o in active_orders}

    none_orders = [
        o
        for o in orders
        if str(o.get("Record_ID")) not in archive_ids
        and str(o.get("Record_ID")) not in active_ids
    ]

    mwl_orders = [
        o
        for o in orders
        if str(o.get("Order_Status", "")).strip() in ("Scheduled", "In Progress")
    ]

    return {
        "archive": archive_orders,
        "active": active_orders,
        "none": none_orders,
        "mwl": mwl_orders,
    }


def slice_count_for_modality(modality: str) -> int:
    return SLICE_COUNTS_BY_MODALITY.get(modality.upper().strip(), 2)


def _generate_phantom_pixels(modality: str, slice_idx: int, total_slices: int, rows: int = 128, cols: int = 128):
    """Create a realistic synthetic 2D anatomical phantom numpy uint16 array."""
    import numpy as np  # type: ignore

    y, x = np.ogrid[:rows, :cols]
    cy, cx = rows / 2.0, cols / 2.0
    z_norm = (slice_idx - (total_slices + 1) / 2.0) / max(total_slices, 1)

    # Outer body contour ellipse varies smoothly along Z
    rx = 44.0 - 6.0 * abs(z_norm)
    ry = 36.0 - 4.0 * abs(z_norm)
    body_mask = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.0

    # Soft tissue gradient
    img = np.zeros((rows, cols), dtype=np.float32)
    radial = np.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2)
    img[body_mask] = 750.0 + 350.0 * (1.0 - radial[body_mask])

    # Internal organs / structures
    left_organ = ((x - (cx - 15)) / 12.0) ** 2 + ((y - (cy - 4 + 4 * z_norm)) / 10.0) ** 2 <= 1.0
    right_organ = ((x - (cx + 15)) / 12.0) ** 2 + ((y - (cy - 4 - 4 * z_norm)) / 10.0) ** 2 <= 1.0
    if modality in ("CT", "MR", "PT"):
        img[left_organ] = 280.0 if modality == "CT" else 1350.0
        img[right_organ] = 320.0 if modality == "CT" else 1280.0
    else:
        img[left_organ] = 1100.0
        img[right_organ] = 1150.0

    # Spine / cortical bone high-intensity landmark
    spine_mask = ((x - cx) / 7.0) ** 2 + ((y - (cy + 20)) / 6.0) ** 2 <= 1.0
    img[spine_mask] = 2600.0 if modality in ("CT", "CR", "DX") else 1850.0

    # Subtle focal lesion / marker shifting across slices
    lesion_mask = ((x - (cx + 8 * z_norm)) / 4.5) ** 2 + ((y - (cy - 10)) / 4.5) ** 2 <= 1.0
    img[lesion_mask] = 1950.0

    # Deterministic slice-level speckle for realism
    rng = np.random.default_rng(seed=slice_idx * 137 + len(modality))
    noise = rng.normal(0.0, 22.0, size=(rows, cols)).astype(np.float32)
    img = np.clip(img + noise * body_mask, 0, 4095).astype(np.uint16)
    return img


def build_study_datasets(order: dict) -> list:
    """Build multi-slice pydicom Dataset objects for a single radiology order."""
    import pydicom  # type: ignore
    from pydicom.dataset import Dataset, FileDataset, FileMetaDataset  # type: ignore
    from pydicom.uid import ExplicitVRLittleEndian, generate_uid  # type: ignore

    modality = str(order.get("Modality") or "OT").upper().strip()
    total_slices = slice_count_for_modality(modality)
    sop_class_uid = SOP_CLASS_BY_MODALITY.get(modality, "1.2.840.10008.5.1.4.1.1.7")

    study_uid = str(order.get("Study_Instance_UID") or generate_uid()).strip()
    series_uid = f"{study_uid}.1"

    family = str(order.get("Legal_Family_Name") or "Doe").strip()
    given = str(order.get("Legal_Given_Name") or "Synthetic").strip()
    patient_name = f"{family}^{given}"

    study_dt_source = order.get("Performed_Start_DateTime") or order.get("Scheduled_DateTime") or order.get("Order_DateTime")
    study_date = excel_serial_to_dicom_date(study_dt_source)
    study_time = excel_serial_to_dicom_time(study_dt_source)
    birth_date = excel_serial_to_dicom_date(order.get("Date_of_Birth"))
    sex = str(order.get("Administrative_Sex") or "O").strip()[:1].upper()
    if sex not in ("M", "F", "O"):
        sex = "O"

    datasets = []
    for idx in range(1, total_slices + 1):
        sop_uid = f"{series_uid}.{idx}"

        file_meta = FileMetaDataset()
        file_meta.FileMetaInformationVersion = b"\x00\x01"
        file_meta.MediaStorageSOPClassUID = sop_class_uid
        file_meta.MediaStorageSOPInstanceUID = sop_uid
        file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        file_meta.ImplementationClassUID = "1.2.826.0.1.3680043.10.5432.1"
        file_meta.ImplementationVersionName = "RIS_ORTHANC_SEED"

        ds = FileDataset(None, Dataset(), file_meta=file_meta, preamble=b"\x00" * 128)
        ds.is_little_endian = True
        ds.is_implicit_VR = False
        ds.SpecificCharacterSet = "ISO_IR 100"

        ds.SOPClassUID = sop_class_uid
        ds.SOPInstanceUID = sop_uid
        ds.StudyInstanceUID = study_uid
        ds.SeriesInstanceUID = series_uid

        ds.PatientID = str(order.get("MRN") or f"MRN-{idx}")
        ds.PatientName = patient_name
        ds.PatientBirthDate = birth_date
        ds.PatientSex = sex

        ds.AccessionNumber = str(order.get("Accession_Number") or "")
        ds.StudyID = str(order.get("Requested_Procedure_ID") or "1")
        ds.StudyDate = study_date
        ds.StudyTime = study_time
        ds.SeriesDate = study_date
        ds.SeriesTime = study_time
        ds.ContentDate = study_date
        ds.ContentTime = study_time

        ds.Modality = modality
        ds.StudyDescription = str(order.get("Requested_Procedure_Description") or f"{modality} Study")[:64]
        ds.SeriesDescription = f"{modality} Synthetic Axial Series"
        ds.BodyPartExamined = str(order.get("Body_Site") or "BODY")[:16].upper()
        ds.ProtocolName = str(order.get("Protocol_Name") or f"{modality}_STANDARD")[:64]
        ds.StationName = str(order.get("Scheduled_Station_AE_Title") or "SYNTH_MODALITY")[:16]
        ds.InstitutionName = str(order.get("Facility_Name") or "Metro General Hospital")[:64]
        ds.ReferringPhysicianName = str(order.get("Referring_Provider_Name") or "Referring^Physician")[:64]

        ds.SeriesNumber = 1
        ds.InstanceNumber = idx
        ds.ImageType = ["ORIGINAL", "PRIMARY", "AXIAL"]

        slice_thickness = 5.0
        slice_location = (idx - 1) * slice_thickness
        ds.Rows = 128
        ds.Columns = 128
        ds.SamplesPerPixel = 1
        ds.PhotometricInterpretation = "MONOCHROME2"
        ds.BitsAllocated = 16
        ds.BitsStored = 12
        ds.HighBit = 11
        ds.PixelRepresentation = 0
        ds.PixelSpacing = [1.5, 1.5]
        ds.SliceThickness = slice_thickness
        ds.SliceLocation = slice_location
        ds.ImagePositionPatient = [0.0, 0.0, slice_location]
        ds.ImageOrientationPatient = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
        ds.WindowCenter = 1024
        ds.WindowWidth = 2048

        pixel_array = _generate_phantom_pixels(modality, idx, total_slices)
        ds.PixelData = pixel_array.tobytes()
        datasets.append(ds)

    return datasets


def _dataset_to_bytes(ds) -> bytes:
    buf = BytesIO()
    ds.save_as(buf, write_like_original=False)
    return buf.getvalue()


def upload_study_stow_rs(datasets: list, host: str, http_port: int, user: str, password: str) -> tuple[bool, str]:
    """Upload all slices of a study via DICOMweb STOW-RS."""
    import requests  # type: ignore

    boundary = f"boundary_{uuid.uuid4().hex}"
    parts = []
    for ds in datasets:
        dicom_bytes = _dataset_to_bytes(ds)
        header = (
            f"--{boundary}\r\n"
            f"Content-Type: application/dicom\r\n\r\n"
        ).encode("utf-8")
        parts.append(header + dicom_bytes + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)

    url = f"http://{host}:{http_port}/dicom-web/studies"
    headers = {
        "Content-Type": f'multipart/related; type="application/dicom"; boundary={boundary}',
        "Accept": "application/dicom+json",
    }
    resp = requests.post(url, data=body, headers=headers, auth=(user, password), timeout=30)
    if 200 <= resp.status_code < 300:
        return True, f"HTTP {resp.status_code}"
    return False, f"HTTP {resp.status_code}: {resp.text[:200]}"


def upload_study_cstore(datasets: list, host: str, dicom_port: int, aet: str) -> tuple[bool, str]:
    """Upload all slices of a study via DICOM C-STORE."""
    from pynetdicom import AE, StoragePresentationContexts  # type: ignore

    ae = AE(ae_title="RIS_SEEDER")
    ae.requested_contexts = StoragePresentationContexts
    assoc = ae.associate(host, dicom_port, ae_title=aet)
    if not assoc.is_established:
        return False, f"Association rejected by {host}:{dicom_port} ({aet})"

    try:
        for ds in datasets:
            status = assoc.send_c_store(ds)
            if not status or status.Status != 0x0000:
                code = f"0x{status.Status:04X}" if status else "None"
                return False, f"C-STORE failed with status {code}"
    finally:
        assoc.release()
    return True, "C-STORE 0x0000"


def write_mwl_files(mwl_orders: list[dict], worklist_dir: Path, dry_run: bool = False) -> list[Path]:
    """Write Modality Worklist `.wl` files for Scheduled and In Progress orders."""
    written: list[Path] = []
    if dry_run:
        for order in mwl_orders:
            acc = str(order.get("Accession_Number") or order.get("Record_ID"))
            written.append(worklist_dir / f"{acc}.wl")
        return written

    from pydicom.dataset import Dataset, FileDataset, FileMetaDataset  # type: ignore
    from pydicom.sequence import Sequence  # type: ignore
    from pydicom.uid import ExplicitVRLittleEndian, generate_uid  # type: ignore

    worklist_dir.mkdir(parents=True, exist_ok=True)
    for order in mwl_orders:
        acc = str(order.get("Accession_Number") or order.get("Record_ID"))
        out_path = worklist_dir / f"{acc}.wl"

        file_meta = FileMetaDataset()
        file_meta.FileMetaInformationVersion = b"\x00\x01"
        file_meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.31"
        file_meta.MediaStorageSOPInstanceUID = generate_uid()
        file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        file_meta.ImplementationClassUID = "1.2.826.0.1.3680043.10.5432.1"

        ds = FileDataset(str(out_path), Dataset(), file_meta=file_meta, preamble=b"\x00" * 128)
        ds.is_little_endian = True
        ds.is_implicit_VR = False
        ds.SpecificCharacterSet = "ISO_IR 100"

        family = str(order.get("Legal_Family_Name") or "Doe").strip()
        given = str(order.get("Legal_Given_Name") or "Synthetic").strip()
        ds.PatientName = f"{family}^{given}"
        ds.PatientID = str(order.get("MRN") or "")
        ds.PatientBirthDate = excel_serial_to_dicom_date(order.get("Date_of_Birth"))
        sex = str(order.get("Administrative_Sex") or "O").strip()[:1].upper()
        ds.PatientSex = sex if sex in ("M", "F", "O") else "O"

        ds.AccessionNumber = acc
        ds.RequestedProcedureID = str(order.get("Requested_Procedure_ID") or "RP-1")
        ds.RequestedProcedureDescription = str(order.get("Requested_Procedure_Description") or "")[:64]
        ds.StudyInstanceUID = str(order.get("Study_Instance_UID") or generate_uid())
        ds.ReferringPhysicianName = str(order.get("Referring_Provider_Name") or "")[:64]

        sps = Dataset()
        sps.Modality = str(order.get("Modality") or "OT").upper().strip()
        sps.ScheduledStationAETitle = str(order.get("Scheduled_Station_AE_Title") or "ANY_SCANNER")
        sched_src = order.get("Scheduled_DateTime") or order.get("Order_DateTime")
        sps.ScheduledProcedureStepStartDate = excel_serial_to_dicom_date(sched_src)
        sps.ScheduledProcedureStepStartTime = excel_serial_to_dicom_time(sched_src)
        sps.ScheduledProcedureStepDescription = str(order.get("Requested_Procedure_Description") or "")[:64]
        sps.ScheduledProcedureStepID = str(order.get("Scheduled_Procedure_Step_ID") or f"SPS-{acc}")
        sps.ScheduledStationName = str(order.get("Scheduled_Location") or "Imaging Suite")[:16]
        ds.ScheduledProcedureStepSequence = Sequence([sps])

        ds.save_as(str(out_path), write_like_original=False)
        written.append(out_path)
    return written


def run_c_echo(host: str, dicom_port: int, aet: str) -> int:
    from pynetdicom import AE  # type: ignore
    from pynetdicom.sop_class import Verification  # type: ignore

    ae = AE(ae_title="RIS_ECHO_SCU")
    ae.add_requested_context(Verification)
    assoc = ae.associate(host, dicom_port, ae_title=aet)
    if not assoc.is_established:
        print(f"[ECHO] FAILED: Could not associate with {aet}@{host}:{dicom_port}")
        return 1
    try:
        status = assoc.send_c_echo()
        if status and status.Status == 0x0000:
            print(f"[ECHO] OK: {aet}@{host}:{dicom_port} responded 0x0000")
            return 0
        print(f"[ECHO] FAILED: Unexpected status {status}")
        return 1
    finally:
        assoc.release()


def run_find_mwl(host: str, dicom_port: int, aet: str) -> int:
    from pydicom.dataset import Dataset  # type: ignore
    from pynetdicom import AE  # type: ignore
    from pynetdicom.sop_class import ModalityWorklistInformationFind  # type: ignore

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

    assoc = ae.associate(host, dicom_port, ae_title=aet)
    if not assoc.is_established:
        print(f"[MWL C-FIND] FAILED: Could not associate with {aet}@{host}:{dicom_port}")
        return 1

    results = []
    try:
        for status, identifier in assoc.send_c_find(query, ModalityWorklistInformationFind):
            if status and status.Status in (0xFF00, 0xFF01) and identifier is not None:
                sps_item = (
                    identifier.ScheduledProcedureStepSequence[0]
                    if getattr(identifier, "ScheduledProcedureStepSequence", None)
                    else Dataset()
                )
                results.append(
                    {
                        "accession": str(getattr(identifier, "AccessionNumber", "")),
                        "patient_id": str(getattr(identifier, "PatientID", "")),
                        "patient_name": str(getattr(identifier, "PatientName", "")),
                        "modality": str(getattr(sps_item, "Modality", "")),
                        "station_aet": str(getattr(sps_item, "ScheduledStationAETitle", "")),
                        "date": str(getattr(sps_item, "ScheduledProcedureStepStartDate", "")),
                        "desc": str(getattr(identifier, "RequestedProcedureDescription", "")),
                    }
                )
    finally:
        assoc.release()

    print(f"\n[MWL C-FIND] {len(results)} worklist item(s) returned from {aet}@{host}:{dicom_port}:")
    print(f"{'Accession':<18} {'PatientID':<12} {'Mod':<5} {'StationAET':<14} {'Date':<10} {'PatientName':<22} {'Procedure'}")
    print("-" * 108)
    for item in results:
        print(
            f"{item['accession']:<18} {item['patient_id']:<12} {item['modality']:<5} "
            f"{item['station_aet']:<14} {item['date']:<10} {item['patient_name']:<22} {item['desc'][:32]}"
        )
    return 0


def print_dry_run_summary(
    classified: dict[str, list[dict]],
    selected_orders: list[dict],
    split: str,
    source_desc: str,
    args: argparse.Namespace,
) -> None:
    total = len(classified["archive"]) + len(classified["active"]) + len(classified["none"])
    print("=" * 96)
    print(f"Orthanc Archive PACS Seeder — DRY RUN (target={args.aet} @ {args.host}:{args.http_port}/{args.dicom_port})")
    print(f"Source : {source_desc}")
    print(
        f"Split  : --split {split} | Total={total} | "
        f"ARCHIVE={len(classified['archive'])} | ACTIVE={len(classified['active'])} | "
        f"NONE={len(classified['none'])} | MWL(Sched/InProg)={len(classified['mwl'])}"
    )
    print("=" * 96)
    print(f"\nSelected Studies for '--split {split}' ({len(selected_orders)} orders):")
    print(f"{'Record_ID':<16} {'Accession_Number':<18} {'Mod':<4} {'Status':<11} {'Result':<12} {'Slices':<6} {'StudyInstanceUID'}")
    print("-" * 116)
    total_slices = 0
    for order in selected_orders:
        mod = str(order.get("Modality") or "OT").upper().strip()
        slices = slice_count_for_modality(mod)
        total_slices += slices
        print(
            f"{str(order.get('Record_ID', '')):<16} "
            f"{str(order.get('Accession_Number', '')):<18} "
            f"{mod:<4} "
            f"{str(order.get('Order_Status', '')):<11} "
            f"{str(order.get('Result_Status', '')):<12} "
            f"{slices:<6} "
            f"{str(order.get('Study_Instance_UID', ''))}"
        )
    print(f"\nPlanned DICOM instances for selected split: {total_slices} slices across {len(selected_orders)} studies.")

    if args.seed_mwl:
        print(f"\nPlanned MWL '.wl' files ({len(classified['mwl'])} Scheduled/In Progress orders):")
        for order in classified["mwl"]:
            print(
                f"  - {order.get('Accession_Number')}.wl "
                f"[{order.get('Modality')}] {order.get('Order_Status')} -> {order.get('Scheduled_Station_AE_Title')}"
            )


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Seed synthetic DICOM studies and Modality Worklists into Orthanc Archive PACS."
    )
    parser.add_argument("--seed-studies", action="store_true", help="Generate and upload synthetic multi-slice DICOM studies.")
    parser.add_argument("--seed-mwl", action="store_true", help="Generate .wl Modality Worklist files for Scheduled/In Progress orders.")
    parser.add_argument("--echo", action="store_true", help="Run DICOM C-ECHO against target Orthanc AE.")
    parser.add_argument("--find-mwl", action="store_true", help="Run DICOM C-FIND Modality Worklist query against target Orthanc AE.")
    parser.add_argument(
        "--split",
        choices=["archive", "all", "active"],
        default="archive",
        help="Deterministic dataset split to seed (default: archive = earliest 10 Final studies).",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print split plan without contacting Orthanc or writing files.")
    parser.add_argument("--transport", choices=["stow", "cstore"], default="stow", help="DICOM upload protocol (default: stow).")
    parser.add_argument("--xlsx", type=Path, default=DEFAULT_XLSX_PATH, help="Path to radiology_orders_synthetic_data_2.xlsx.")
    parser.add_argument("--worklist-dir", type=Path, default=DEFAULT_WORKLIST_DIR, help="Directory for generated .wl files.")
    parser.add_argument("--host", default="localhost", help="Orthanc host (default: localhost).")
    parser.add_argument("--http-port", type=int, default=8043, help="Orthanc HTTP port (default: 8043).")
    parser.add_argument("--dicom-port", type=int, default=4243, help="Orthanc DICOM port (default: 4243).")
    parser.add_argument("--aet", default="ORTHANC_ARCHIVE", help="Orthanc DICOM AE Title (default: ORTHANC_ARCHIVE).")
    parser.add_argument("--user", default="ris_service", help="Orthanc HTTP Basic Auth username (default: ris_service).")
    parser.add_argument("--password", default="RisSync@123", help="Orthanc HTTP Basic Auth password.")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    orders, source_desc = load_orders(args.xlsx)
    classified = classify_orders(orders)

    if args.split == "archive":
        selected_orders = classified["archive"]
    elif args.split == "active":
        selected_orders = classified["active"]
    else:
        selected_orders = classified["archive"] + classified["active"]

    if args.dry_run:
        print_dry_run_summary(classified, selected_orders, args.split, source_desc, args)
        return 0

    if not any([args.seed_studies, args.seed_mwl, args.echo, args.find_mwl]):
        parser.print_help()
        return 0

    exit_code = 0

    if args.echo:
        exit_code |= run_c_echo(args.host, args.dicom_port, args.aet)

    if args.seed_mwl:
        paths = write_mwl_files(classified["mwl"], args.worklist_dir, dry_run=False)
        print(f"[MWL] Wrote {len(paths)} worklist file(s) to {args.worklist_dir}")

    if args.seed_studies:
        print(
            f"[SEED] Generating and uploading {len(selected_orders)} study/studies "
            f"(split={args.split}, transport={args.transport}) to {args.aet} ({args.host}:{args.http_port}/{args.dicom_port})..."
        )
        ok_count = 0
        for order in selected_orders:
            acc = str(order.get("Accession_Number") or order.get("Record_ID"))
            datasets = build_study_datasets(order)
            if args.transport == "cstore":
                ok, detail = upload_study_cstore(datasets, args.host, args.dicom_port, args.aet)
            else:
                ok, detail = upload_study_stow_rs(datasets, args.host, args.http_port, args.user, args.password)
            status_label = "OK" if ok else "FAIL"
            print(f"  [{status_label}] {order.get('Record_ID')} | {acc} | {order.get('Modality')} | {len(datasets)} slices | {detail}")
            if ok:
                ok_count += 1
            else:
                exit_code = 1
        print(f"[SEED] Completed: {ok_count}/{len(selected_orders)} studies uploaded.")

    if args.find_mwl:
        exit_code |= run_find_mwl(args.host, args.dicom_port, args.aet)

    return exit_code


if __name__ == "__main__":
    sys.exit(main())
