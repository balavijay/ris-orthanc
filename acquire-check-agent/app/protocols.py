"""Protocol library, Diagnostic Reference Levels (DRLs), and scanner capabilities."""

from __future__ import annotations

from typing import Any

IONIZING_MODALITIES = {"CT", "CR", "DX", "MG", "PT"}

PROTOCOL_LIBRARY: list[dict[str, Any]] = [
    {
        "protocol_id": "CT-CHEST-PE-v2",
        "name": "CT Pulmonary Angiography (PE)",
        "version": "2.0",
        "modality": "CT",
        "body_part": "CHEST",
        "indications_covered": [
            "pulmonary embolism",
            "pe",
            "dvt",
            "acute chest pain",
            "shortness of breath",
            "hypoxia",
            "tachycardia",
        ],
        "sequences_or_phases": ["Scout", "Bolus Tracking", "Pulmonary Arterial Phase"],
        "contrast_rule": "IV iodinated contrast mandatory (bolus-tracked pulmonary arterial phase)",
        "contrast_required": True,
        "expected_series_count": 3,
        "expected_min_images": 120,
        "drl_ctdivol_mgy": 12.0,
        "drl_dlp_mgycm": 450.0,
        "drl_dap_gycm2": None,
        "ionizing": True,
        "approved_by": "Chief of Thoracic Imaging",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "CT-CHEST-LD-v1",
        "name": "Low-Dose Non-Contrast Chest CT",
        "version": "1.0",
        "modality": "CT",
        "body_part": "CHEST",
        "indications_covered": [
            "pulmonary nodule",
            "nodule follow-up",
            "lung screening",
            "screening",
            "cough",
            "non-contrast chest",
            "interstitial lung",
        ],
        "sequences_or_phases": ["Scout", "Low-Dose Inspiratory Helical"],
        "contrast_rule": "Non-contrast low-dose acquisition",
        "contrast_required": False,
        "expected_series_count": 2,
        "expected_min_images": 80,
        "drl_ctdivol_mgy": 3.0,
        "drl_dlp_mgycm": 120.0,
        "drl_dap_gycm2": None,
        "ionizing": True,
        "approved_by": "Chief of Thoracic Imaging",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "CT-ABD-PEL-PV-v3",
        "name": "CT Abdomen & Pelvis Portal Venous",
        "version": "3.0",
        "modality": "CT",
        "body_part": "ABDOMEN",
        "indications_covered": [
            "abdominal pain",
            "right lower quadrant pain",
            "rlq pain",
            "appendicitis",
            "diverticulitis",
            "abscess",
            "mass",
            "bowel obstruction",
            "pelvis",
            "abdomen",
        ],
        "sequences_or_phases": ["Scout", "Portal Venous Phase (70s)", "Coronal/Sagittal MPR"],
        "contrast_rule": "IV iodinated contrast portal venous phase (70s delay)",
        "contrast_required": True,
        "expected_series_count": 3,
        "expected_min_images": 140,
        "drl_ctdivol_mgy": 14.0,
        "drl_dlp_mgycm": 600.0,
        "drl_dap_gycm2": None,
        "ionizing": True,
        "approved_by": "Chief of Abdominal Imaging",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "CT-HEAD-NC-v2",
        "name": "Non-Contrast CT Head",
        "version": "2.0",
        "modality": "CT",
        "body_part": "HEAD",
        "indications_covered": [
            "headache",
            "trauma",
            "acute stroke",
            "hemorrhage",
            "bleed",
            "syncope",
            "mental status",
            "head",
            "brain",
        ],
        "sequences_or_phases": ["Scout", "Axial 5mm Brain/Bone"],
        "contrast_rule": "Non-contrast urgent intracranial evaluation",
        "contrast_required": False,
        "expected_series_count": 2,
        "expected_min_images": 32,
        "drl_ctdivol_mgy": 55.0,
        "drl_dlp_mgycm": 950.0,
        "drl_dap_gycm2": None,
        "ionizing": True,
        "approved_by": "Chief of Neuroradiology",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "MR-BRAIN-STROKE-v3",
        "name": "MRI Brain Acute Stroke / Neuro Protocol",
        "version": "3.0",
        "modality": "MR",
        "body_part": "BRAIN",
        "indications_covered": [
            "stroke",
            "tia",
            "seizure",
            "headache",
            "tumor",
            "mass",
            "aneurysm",
            "neurological deficit",
            "brain",
            "head",
        ],
        "sequences_or_phases": ["Localizer", "DWI/ADC", "FLAIR", "SWI/T2*", "3D TOF MRA"],
        "contrast_rule": "Non-contrast rapid stroke/neuro baseline (gadolinium optional for mass/tumor)",
        "contrast_required": False,
        "expected_series_count": 5,
        "expected_min_images": 90,
        "drl_ctdivol_mgy": None,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": None,
        "ionizing": False,
        "approved_by": "Chief of Neuroradiology",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "MR-SPINE-MSK-v2",
        "name": "MRI Spine & Musculoskeletal Standard",
        "version": "2.0",
        "modality": "MR",
        "body_part": "SPINE",
        "indications_covered": [
            "spine",
            "radiculopathy",
            "back pain",
            "cord compression",
            "disc",
            "knee",
            "shoulder",
            "tear",
            "msk",
            "extremity",
            "joint",
        ],
        "sequences_or_phases": ["Localizer", "Sagittal T1", "Sagittal T2/STIR", "Axial T2"],
        "contrast_rule": "Non-contrast unless post-op/infection/tumor indication",
        "contrast_required": False,
        "expected_series_count": 4,
        "expected_min_images": 64,
        "drl_ctdivol_mgy": None,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": None,
        "ionizing": False,
        "approved_by": "Chief of MSK Radiology",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "US-ABD-COMP-v1",
        "name": "Complete Abdominal Ultrasound",
        "version": "1.0",
        "modality": "US",
        "body_part": "ABDOMEN",
        "indications_covered": [
            "ruq pain",
            "gallbladder",
            "cholecystitis",
            "liver",
            "renal",
            "ascites",
            "jaundice",
            "abdominal pain",
            "abdomen",
        ],
        "sequences_or_phases": ["Liver", "Biliary/Gallbladder", "Pancreas/Aorta", "Kidneys/Spleen"],
        "contrast_rule": "Non-contrast grayscale + color Doppler",
        "contrast_required": False,
        "expected_series_count": 4,
        "expected_min_images": 24,
        "drl_ctdivol_mgy": None,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": None,
        "ionizing": False,
        "approved_by": "Chief of Ultrasound",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "US-PELV-v1",
        "name": "Pelvic / Obstetric Ultrasound",
        "version": "1.0",
        "modality": "US",
        "body_part": "PELVIS",
        "indications_covered": [
            "pelvic pain",
            "pelvis",
            "pregnancy",
            "obstetric",
            "ovarian",
            "uterine",
            "fibroid",
            "adnexal",
        ],
        "sequences_or_phases": ["Transabdominal Uterus", "Adnexa/Ovaries", "Doppler"],
        "contrast_rule": "Non-contrast grayscale + Doppler (full bladder protocol)",
        "contrast_required": False,
        "expected_series_count": 3,
        "expected_min_images": 18,
        "drl_ctdivol_mgy": None,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": None,
        "ionizing": False,
        "approved_by": "Chief of Ultrasound",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "CR-CXR-2V-v1",
        "name": "Chest Radiograph 2-View (PA & Lateral)",
        "version": "1.0",
        "modality": "CR",
        "body_part": "CHEST",
        "indications_covered": [
            "cough",
            "pneumonia",
            "effusion",
            "chest pain",
            "shortness of breath",
            "line placement",
            "chest",
        ],
        "sequences_or_phases": ["PA Upright", "Lateral Upright"],
        "contrast_rule": "Non-contrast digital/computed radiography",
        "contrast_required": False,
        "expected_series_count": 2,
        "expected_min_images": 2,
        "drl_ctdivol_mgy": None,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": 0.25,
        "ionizing": True,
        "approved_by": "Chief of Thoracic Imaging",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "DX-MSK-v1",
        "name": "Digital Musculoskeletal Radiography (2-3 View)",
        "version": "1.0",
        "modality": "DX",
        "body_part": "EXTREMITY",
        "indications_covered": [
            "fracture",
            "trauma",
            "arthritis",
            "joint pain",
            "injury",
            "extremity",
            "wrist",
            "ankle",
            "knee",
            "spine",
        ],
        "sequences_or_phases": ["AP View", "Lateral/Oblique View"],
        "contrast_rule": "Non-contrast digital radiography",
        "contrast_required": False,
        "expected_series_count": 2,
        "expected_min_images": 2,
        "drl_ctdivol_mgy": None,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": 0.40,
        "ionizing": True,
        "approved_by": "Chief of MSK Radiology",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "MG-SCREEN-TOMO-v2",
        "name": "Screening Digital Breast Tomosynthesis (2D + 3D)",
        "version": "2.0",
        "modality": "MG",
        "body_part": "BREAST",
        "indications_covered": [
            "screening",
            "mammogram",
            "breast",
            "dense breast",
            "lump",
            "mass",
            "recall",
        ],
        "sequences_or_phases": ["RCC", "LCC", "RMLO", "LMLO"],
        "contrast_rule": "Non-contrast bilateral 2D/3D tomosynthesis",
        "contrast_required": False,
        "expected_series_count": 4,
        "expected_min_images": 4,
        "drl_ctdivol_mgy": 2.5,
        "drl_dlp_mgycm": None,
        "drl_dap_gycm2": None,
        "ionizing": True,
        "approved_by": "Chief of Breast Imaging",
        "effective_date": "2026-01-01",
    },
    {
        "protocol_id": "PT-ONC-FDG-v1",
        "name": "Whole-Body 18F-FDG PET/CT Oncology Staging",
        "version": "1.0",
        "modality": "PT",
        "body_part": "WHOLE_BODY",
        "indications_covered": [
            "staging",
            "oncology",
            "lymphoma",
            "carcinoma",
            "cancer",
            "metastasis",
            "fdg",
            "nodule characterization",
        ],
        "sequences_or_phases": ["Low-Dose Attenuation CT", "Whole-Body PET Emission", "Fused PET/CT"],
        "contrast_rule": "18F-FDG radiotracer + low-dose non-contrast CT attenuation",
        "contrast_required": False,
        "expected_series_count": 3,
        "expected_min_images": 180,
        "drl_ctdivol_mgy": 10.0,
        "drl_dlp_mgycm": 550.0,
        "drl_dap_gycm2": None,
        "ionizing": True,
        "approved_by": "Chief of Nuclear Medicine",
        "effective_date": "2026-01-01",
    },
]

_PROTOCOLS_BY_ID: dict[str, dict[str, Any]] = {
    p["protocol_id"]: p for p in PROTOCOL_LIBRARY
}

SCANNER_CAPABILITIES: dict[str, dict[str, Any]] = {
    "CT_SCANNER1": {
        "station_ae": "CT_SCANNER1",
        "room": "Main CT Suite 1 (1st floor)",
        "modalities": ["CT"],
        "supports_contrast": True,
        "capabilities": ["routine", "contrast", "abdomen_pelvis", "chest", "neuro", "angio"],
        "status": "up",
    },
    "DAL_CT_ED1": {
        "station_ae": "DAL_CT_ED1",
        "room": "ED CT Scanner 1 (ground floor)",
        "modalities": ["CT"],
        "supports_contrast": True,
        "capabilities": ["emergency", "trauma", "stat", "contrast", "angio"],
        "status": "up",
    },
    "DAL_CT_01": {
        "station_ae": "DAL_CT_01",
        "room": "Main CT Suite 1 (1st floor)",
        "modalities": ["CT"],
        "supports_contrast": True,
        "capabilities": ["routine", "contrast", "cardiac", "abdomen_pelvis", "chest", "neuro"],
        "status": "up",
    },
    "FTW_CT_02": {
        "station_ae": "FTW_CT_02",
        "room": "CT Room 2 (1st floor)",
        "modalities": ["CT"],
        "supports_contrast": True,
        "capabilities": ["routine", "contrast", "abdomen_pelvis", "chest", "neuro"],
        "status": "up",
    },
    "DAL_MR_01": {
        "station_ae": "DAL_MR_01",
        "room": "MRI Room 1 (1st floor)",
        "modalities": ["MR"],
        "supports_contrast": True,
        "field_strength": "1.5T",
        "capabilities": ["1.5T", "contrast", "neuro", "msk", "spine", "wide_bore"],
        "status": "up",
    },
    "DAL_MR_02": {
        "station_ae": "DAL_MR_02",
        "room": "MRI Room 2 (1st floor)",
        "modalities": ["MR"],
        "supports_contrast": True,
        "field_strength": "3T",
        "capabilities": ["3T", "contrast", "neuro", "cardiac", "body", "stroke"],
        "status": "up",
    },
    "DAL_MR_PEDS1": {
        "station_ae": "DAL_MR_PEDS1",
        "room": "Pediatric MRI 1 (1st floor)",
        "modalities": ["MR"],
        "supports_contrast": True,
        "field_strength": "1.5T",
        "capabilities": ["1.5T", "pediatric", "sedation", "contrast", "neuro"],
        "status": "up",
    },
    "FTW_US_01": {
        "station_ae": "FTW_US_01",
        "room": "Ultrasound Room 1 (2nd floor)",
        "modalities": ["US"],
        "supports_contrast": False,
        "capabilities": ["abdomen", "pelvic", "vascular", "doppler", "thyroid"],
        "status": "up",
    },
    "DAL_US_02": {
        "station_ae": "DAL_US_02",
        "room": "Ultrasound Room 2 (2nd floor)",
        "modalities": ["US"],
        "supports_contrast": False,
        "capabilities": ["abdomen", "ob_gyn", "soft_tissue", "vascular", "doppler"],
        "status": "up",
    },
    "DAL_CR_01": {
        "station_ae": "DAL_CR_01",
        "room": "Radiography Room 1 (ground floor)",
        "modalities": ["CR", "DX"],
        "supports_contrast": False,
        "capabilities": ["general_radiography", "chest", "orthopedic"],
        "status": "up",
    },
    "DAL_CR_PORT2": {
        "station_ae": "DAL_CR_PORT2",
        "room": "Portable Unit 2 (ground floor)",
        "modalities": ["CR", "DX"],
        "supports_contrast": False,
        "capabilities": ["portable", "bedside", "icu"],
        "status": "up",
    },
    "FTW_CR_PORT2": {
        "station_ae": "FTW_CR_PORT2",
        "room": "Unit 3B Bed 12 (3rd floor)",
        "modalities": ["CR", "DX"],
        "supports_contrast": False,
        "capabilities": ["inpatient", "bedside", "portable"],
        "status": "up",
    },
    "PLN_DX_01": {
        "station_ae": "PLN_DX_01",
        "room": "X-Ray Room 1 (ground floor)",
        "modalities": ["DX", "CR"],
        "supports_contrast": False,
        "capabilities": ["general_radiography", "chest", "musculoskeletal"],
        "status": "up",
    },
    "DAL_DX_03": {
        "station_ae": "DAL_DX_03",
        "room": "X-Ray Room 3 (ground floor)",
        "modalities": ["DX", "CR"],
        "supports_contrast": False,
        "capabilities": ["general_radiography", "chest", "musculoskeletal"],
        "status": "up",
    },
    "DAL_MG_01": {
        "station_ae": "DAL_MG_01",
        "room": "Mammo Suite A (2nd floor)",
        "modalities": ["MG"],
        "supports_contrast": False,
        "capabilities": ["screening", "diagnostic", "3d_tomosynthesis"],
        "status": "up",
    },
    "PLA_MG_01": {
        "station_ae": "PLA_MG_01",
        "room": "Breast Center Suite A (2nd floor)",
        "modalities": ["MG"],
        "supports_contrast": False,
        "capabilities": ["screening", "diagnostic", "3d_tomosynthesis", "biopsy"],
        "status": "up",
    },
    "DAL_PT_01": {
        "station_ae": "DAL_PT_01",
        "room": "PET/CT Suite 1 (3rd floor)",
        "modalities": ["PT", "CT"],
        "supports_contrast": True,
        "capabilities": ["fdg_pet", "oncology", "whole_body"],
        "status": "up",
    },
}


def get_all_protocols() -> list[dict[str, Any]]:
    """Return a copy of all protocol definitions."""
    return [dict(p) for p in PROTOCOL_LIBRARY]


def get_protocol_by_id(protocol_id: str | None) -> dict[str, Any] | None:
    """Lookup a protocol definition by exact or case-insensitive protocol_id."""
    if not protocol_id:
        return None
    cleaned = protocol_id.strip()
    if cleaned in _PROTOCOLS_BY_ID:
        return dict(_PROTOCOLS_BY_ID[cleaned])
    lowered = cleaned.lower()
    for pid, proto in _PROTOCOLS_BY_ID.items():
        if pid.lower() == lowered:
            return dict(proto)
    return None


def get_drl_count() -> int:
    """Count protocols that define at least one Diagnostic Reference Level."""
    return sum(
        1
        for p in PROTOCOL_LIBRARY
        if any(
            p.get(k) is not None
            for k in ("drl_ctdivol_mgy", "drl_dlp_mgycm", "drl_dap_gycm2")
        )
    )


def match_protocol(
    modality: str,
    body_part: str,
    indication: str,
    description: str,
    contrast: bool | None = None,
    requested_protocol_id: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any] | None, str]:
    """Select the best matching primary and alternative protocol from the library."""
    if requested_protocol_id:
        explicit = get_protocol_by_id(requested_protocol_id)
        if explicit is not None:
            alt = _pick_alternative(explicit, modality)
            return explicit, alt, f"Matched requested protocol {explicit['protocol_id']} ({explicit['name']})."

    mod = (modality or "CT").strip().upper()
    bp = (body_part or "").strip().lower()
    ind = (indication or "").strip().lower()
    desc = (description or "").strip().lower()
    combined = f"{bp} {ind} {desc}".strip()

    # Modality candidates (allow CR/DX cross-matching if needed)
    candidates = [p for p in PROTOCOL_LIBRARY if p["modality"] == mod]
    if not candidates and mod in {"CR", "DX"}:
        candidates = [p for p in PROTOCOL_LIBRARY if p["modality"] in {"CR", "DX"}]
    if not candidates:
        candidates = [p for p in PROTOCOL_LIBRARY if p["modality"] == "CT"]

    scored: list[tuple[int, dict[str, Any]]] = []
    for proto in candidates:
        score = 10
        p_bp = proto["body_part"].lower()
        if p_bp in combined or (p_bp == "abdomen" and "pelv" in combined) or (p_bp == "brain" and "head" in combined):
            score += 25
        for kw in proto["indications_covered"]:
            if kw in combined:
                score += 18
        if contrast is True and proto["contrast_required"]:
            score += 12
        elif contrast is False and not proto["contrast_required"]:
            score += 12
        elif contrast is False and proto["contrast_required"]:
            score -= 10
        if "low-dose" in combined or "low dose" in combined or "nodule" in combined:
            if proto["protocol_id"] == "CT-CHEST-LD-v1":
                score += 20
        if "pe" in ind.split() or "pulmonary embolism" in combined or "embol" in combined:
            if proto["protocol_id"] == "CT-CHEST-PE-v2":
                score += 30
        scored.append((score, proto))

    scored.sort(key=lambda item: (-item[0], item[1]["protocol_id"]))
    primary = dict(scored[0][1])
    alt = dict(scored[1][1]) if len(scored) > 1 else _pick_alternative(primary, mod)
    reason = (
        f"Matched {primary['protocol_id']} ({primary['name']}) for {mod} "
        f"{body_part or primary['body_part']} based on clinical indication and contrast profile."
    )
    return primary, alt, reason


def _pick_alternative(primary: dict[str, Any], modality: str) -> dict[str, Any] | None:
    pid = primary["protocol_id"]
    if pid == "CT-CHEST-PE-v2":
        return get_protocol_by_id("CT-CHEST-LD-v1")
    if pid == "CT-CHEST-LD-v1":
        return get_protocol_by_id("CR-CXR-2V-v1")
    if pid == "CT-ABD-PEL-PV-v3":
        return get_protocol_by_id("US-ABD-COMP-v1")
    if pid == "CT-HEAD-NC-v2":
        return get_protocol_by_id("MR-BRAIN-STROKE-v3")
    if pid == "MR-BRAIN-STROKE-v3":
        return get_protocol_by_id("CT-HEAD-NC-v2")
    if pid == "MR-SPINE-MSK-v2":
        return get_protocol_by_id("DX-MSK-v1")
    if pid == "US-ABD-COMP-v1":
        return get_protocol_by_id("CT-ABD-PEL-PV-v3")
    if pid == "US-PELV-v1":
        return get_protocol_by_id("US-ABD-COMP-v1")
    if pid == "CR-CXR-2V-v1":
        return get_protocol_by_id("CT-CHEST-LD-v1")
    if pid == "DX-MSK-v1":
        return get_protocol_by_id("MR-SPINE-MSK-v2")
    if pid == "MG-SCREEN-TOMO-v2":
        return get_protocol_by_id("US-ABD-COMP-v1")
    if pid == "PT-ONC-FDG-v1":
        return get_protocol_by_id("CT-ABD-PEL-PV-v3")
    for proto in PROTOCOL_LIBRARY:
        if proto["protocol_id"] != pid and proto["modality"] == modality:
            return dict(proto)
    return None


def check_scanner_compatibility(
    station_ae: str | None,
    modality: str,
    protocol: dict[str, Any],
) -> tuple[bool, str]:
    """Check whether the assigned scanner AE supports the protocol's modality & contrast."""
    ae = (station_ae or "").strip()
    if not ae:
        return True, "No station AE assigned yet; compatible with standard fleet scanners."

    scanner = SCANNER_CAPABILITIES.get(ae)
    if scanner is None:
        # Unknown/synthetic AE title: check if AE prefix hints modality mismatch
        ae_u = ae.upper()
        proto_mod = protocol["modality"].upper()
        for m in ("CT", "MR", "US", "MG", "PT", "CR", "DX"):
            if f"_{m}_" in ae_u or ae_u.startswith(f"{m}_"):
                if m != proto_mod and not ({m, proto_mod} <= {"CR", "DX"}):
                    return (
                        False,
                        f"Station AE '{ae}' indicates {m} modality, incompatible with {proto_mod} protocol {protocol['protocol_id']}.",
                    )
        return True, f"Station AE '{ae}' accepted (generic scanner capability)."

    if scanner.get("status") != "up":
        return False, f"Scanner '{ae}' is currently offline/down."

    supported_mods = set(scanner.get("modalities") or [])
    proto_mod = protocol["modality"].upper()
    if proto_mod not in supported_mods and not (
        proto_mod in {"CR", "DX"} and bool(supported_mods & {"CR", "DX"})
    ):
        return (
            False,
            f"Scanner '{ae}' ({'/'.join(sorted(supported_mods))}) does not support {proto_mod} protocol {protocol['protocol_id']}.",
        )

    if protocol.get("contrast_required") and not scanner.get("supports_contrast", True):
        return False, f"Scanner '{ae}' does not support contrast administration required by {protocol['protocol_id']}."

    return True, f"Scanner '{ae}' ({scanner.get('room', ae)}) verified compatible with {protocol['protocol_id']}."
