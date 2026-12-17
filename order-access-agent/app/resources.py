"""Resource Master with canonical floor tags and capability metadata."""

from __future__ import annotations

import re
from typing import Any

FLOOR_GROUND = "ground floor"
FLOOR_FIRST = "1st floor"
FLOOR_SECOND = "2nd floor"
FLOOR_THIRD = "3rd floor"

FLOOR_LEVEL_MAP: dict[str, int] = {
    FLOOR_GROUND: 0,
    FLOOR_FIRST: 1,
    FLOOR_SECOND: 2,
    FLOOR_THIRD: 3,
}

# Canonical base room -> floor tag mapping (matches RIS room-floors.ts)
BASE_ROOM_FLOORS: dict[str, str] = {
    # Ground floor (0)
    "ED CT Scanner 1": FLOOR_GROUND,
    "ED CT Suite 1": FLOOR_GROUND,
    "X-Ray Room 1": FLOOR_GROUND,
    "X-Ray Room 3": FLOOR_GROUND,
    "Radiography Room 1": FLOOR_GROUND,
    "Portable Unit 2": FLOOR_GROUND,
    # 1st floor (1)
    "CT Room 2": FLOOR_FIRST,
    "Main CT Suite 1": FLOOR_FIRST,
    "MRI Room 1": FLOOR_FIRST,
    "MRI Room 2": FLOOR_FIRST,
    "Main MRI Bay 2": FLOOR_FIRST,
    "Pediatric MRI 1": FLOOR_FIRST,
    # 2nd floor (2)
    "Ultrasound Room 1": FLOOR_SECOND,
    "Ultrasound Room 2": FLOOR_SECOND,
    "Mammo Suite A": FLOOR_SECOND,
    "Breast Center Suite A": FLOOR_SECOND,
    # 3rd floor (3)
    "PET/CT Suite 1": FLOOR_THIRD,
    "Nuclear Med PET Bay": FLOOR_THIRD,
    "Unit 3B Bed 12": FLOOR_THIRD,
}

_TRAILING_FLOOR_RE = re.compile(
    r"\s*\((ground floor|1st floor|2nd floor|3rd floor|\d+(?:st|nd|rd|th)\s+floor)\)\s*$",
    re.IGNORECASE,
)


def strip_floor_tag(room_name: str) -> str:
    """Remove any trailing '(... floor)' tag from a room name."""
    return _TRAILING_FLOOR_RE.sub("", (room_name or "").strip()).strip()


def extract_floor_tag(room_name: str) -> str | None:
    """Extract normalized floor tag from a room string if present or mapped."""
    raw = (room_name or "").strip()
    if not raw:
        return None
    match = _TRAILING_FLOOR_RE.search(raw)
    if match:
        return match.group(1).lower()
    base = strip_floor_tag(raw)
    for known_base, floor in BASE_ROOM_FLOORS.items():
        if known_base.lower() == base.lower():
            return floor
    return None


def with_floor_tag(room_name: str, default_floor: str = FLOOR_FIRST) -> str:
    """Return canonical '<base room> (<floor>)' string idempotently."""
    raw = (room_name or "").strip()
    if not raw:
        return raw
    base = strip_floor_tag(raw)
    floor = extract_floor_tag(raw) or default_floor
    return f"{base} ({floor})"


def get_floor_level(floor: str | None) -> int:
    """Return numeric floor level (0 = ground floor, 1 = 1st, etc.)."""
    if not floor:
        return 1
    normalized = floor.strip().lower()
    if normalized in FLOOR_LEVEL_MAP:
        return FLOOR_LEVEL_MAP[normalized]
    if "ground" in normalized:
        return 0
    match = re.match(r"(\d+)", normalized)
    if match:
        return int(match.group(1))
    return 1


RESOURCE_MASTER: list[dict[str, Any]] = [
    # (ground floor)
    {
        "base_room": "ED CT Scanner 1",
        "room": "ED CT Scanner 1 (ground floor)",
        "ae_title": "DAL_CT_ED1",
        "floor": FLOOR_GROUND,
        "floor_level": 0,
        "site": "Dallas Main ED",
        "modalities": ["CT"],
        "capabilities": [
            "emergency",
            "trauma",
            "stat",
            "contrast",
            "angio",
            "wheelchair_accessible",
            "stretcher_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "ED CT Suite 1",
        "room": "ED CT Suite 1 (ground floor)",
        "ae_title": "DAL_CT_ED1",
        "floor": FLOOR_GROUND,
        "floor_level": 0,
        "site": "Dallas Main ED",
        "modalities": ["CT"],
        "capabilities": [
            "emergency",
            "trauma",
            "stat",
            "contrast",
            "angio",
            "wheelchair_accessible",
            "stretcher_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "X-Ray Room 1",
        "room": "X-Ray Room 1 (ground floor)",
        "ae_title": "PLN_DX_01",
        "floor": FLOOR_GROUND,
        "floor_level": 0,
        "site": "Plano Clinic",
        "modalities": ["DX", "CR"],
        "capabilities": [
            "general_radiography",
            "chest",
            "musculoskeletal",
            "wheelchair_accessible",
            "stretcher_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "X-Ray Room 3",
        "room": "X-Ray Room 3 (ground floor)",
        "ae_title": "DAL_DX_03",
        "floor": FLOOR_GROUND,
        "floor_level": 0,
        "site": "Dallas Main",
        "modalities": ["DX", "CR"],
        "capabilities": [
            "general_radiography",
            "chest",
            "musculoskeletal",
            "wheelchair_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "Radiography Room 1",
        "room": "Radiography Room 1 (ground floor)",
        "ae_title": "DAL_CR_01",
        "floor": FLOOR_GROUND,
        "floor_level": 0,
        "site": "Dallas Main",
        "modalities": ["CR", "DX"],
        "capabilities": [
            "general_radiography",
            "chest",
            "orthopedic",
            "wheelchair_accessible",
            "stretcher_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "Portable Unit 2",
        "room": "Portable Unit 2 (ground floor)",
        "ae_title": "DAL_CR_PORT2",
        "floor": FLOOR_GROUND,
        "floor_level": 0,
        "site": "Dallas Main",
        "modalities": ["CR", "DX"],
        "capabilities": [
            "portable",
            "bedside",
            "icu",
            "wheelchair_accessible",
            "stretcher_accessible",
        ],
        "status": "up",
    },
    # (1st floor)
    {
        "base_room": "CT Room 2",
        "room": "CT Room 2 (1st floor)",
        "ae_title": "FTW_CT_02",
        "floor": FLOOR_FIRST,
        "floor_level": 1,
        "site": "Fort Worth Center",
        "modalities": ["CT"],
        "capabilities": [
            "routine",
            "contrast",
            "abdomen_pelvis",
            "chest",
            "neuro",
            "wheelchair_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "Main CT Suite 1",
        "room": "Main CT Suite 1 (1st floor)",
        "ae_title": "DAL_CT_01",
        "floor": FLOOR_FIRST,
        "floor_level": 1,
        "site": "Dallas Main",
        "modalities": ["CT"],
        "capabilities": [
            "routine",
            "contrast",
            "cardiac",
            "abdomen_pelvis",
            "chest",
            "neuro",
            "wheelchair_accessible",
            "stretcher_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "MRI Room 1",
        "room": "MRI Room 1 (1st floor)",
        "ae_title": "DAL_MR_01",
        "floor": FLOOR_FIRST,
        "floor_level": 1,
        "site": "Dallas Main",
        "modalities": ["MR"],
        "capabilities": [
            "1.5T",
            "contrast",
            "neuro",
            "msk",
            "spine",
            "wide_bore",
            "wheelchair_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "MRI Room 2",
        "room": "MRI Room 2 (1st floor)",
        "ae_title": "DAL_MR_02",
        "floor": FLOOR_FIRST,
        "floor_level": 1,
        "site": "Dallas Main",
        "modalities": ["MR"],
        "capabilities": [
            "3T",
            "contrast",
            "neuro",
            "cardiac",
            "body",
            "wheelchair_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "Main MRI Bay 2",
        "room": "Main MRI Bay 2 (1st floor)",
        "ae_title": "DAL_MR_02",
        "floor": FLOOR_FIRST,
        "floor_level": 1,
        "site": "Dallas Main",
        "modalities": ["MR"],
        "capabilities": [
            "3T",
            "contrast",
            "neuro",
            "stroke",
            "gadolinium",
            "wheelchair_accessible",
        ],
        "status": "up",
    },
    {
        "base_room": "Pediatric MRI 1",
        "room": "Pediatric MRI 1 (1st floor)",
        "ae_title": "DAL_MR_PEDS1",
        "floor": FLOOR_FIRST,
        "floor_level": 1,
        "site": "Dallas Main",
        "modalities": ["MR"],
        "capabilities": [
            "1.5T",
            "pediatric",
            "sedation",
            "contrast",
            "neuro",
            "wheelchair_accessible",
        ],
        "status": "up",
    },
    # (2nd floor)
    {
        "base_room": "Ultrasound Room 1",
        "room": "Ultrasound Room 1 (2nd floor)",
        "ae_title": "FTW_US_01",
        "floor": FLOOR_SECOND,
        "floor_level": 2,
        "site": "Fort Worth Center",
        "modalities": ["US"],
        "capabilities": [
            "abdomen",
            "pelvic",
            "vascular",
            "doppler",
            "thyroid",
        ],
        "status": "up",
    },
    {
        "base_room": "Ultrasound Room 2",
        "room": "Ultrasound Room 2 (2nd floor)",
        "ae_title": "DAL_US_02",
        "floor": FLOOR_SECOND,
        "floor_level": 2,
        "site": "Dallas Main",
        "modalities": ["US"],
        "capabilities": [
            "abdomen",
            "ob_gyn",
            "soft_tissue",
            "vascular",
            "doppler",
        ],
        "status": "up",
    },
    {
        "base_room": "Mammo Suite A",
        "room": "Mammo Suite A (2nd floor)",
        "ae_title": "DAL_MG_01",
        "floor": FLOOR_SECOND,
        "floor_level": 2,
        "site": "Dallas Main",
        "modalities": ["MG"],
        "capabilities": [
            "screening",
            "diagnostic",
            "3d_tomosynthesis",
        ],
        "status": "up",
    },
    {
        "base_room": "Breast Center Suite A",
        "room": "Breast Center Suite A (2nd floor)",
        "ae_title": "PLA_MG_01",
        "floor": FLOOR_SECOND,
        "floor_level": 2,
        "site": "Plano Breast Center",
        "modalities": ["MG"],
        "capabilities": [
            "screening",
            "diagnostic",
            "3d_tomosynthesis",
            "biopsy",
        ],
        "status": "up",
    },
    # (3rd floor)
    {
        "base_room": "PET/CT Suite 1",
        "room": "PET/CT Suite 1 (3rd floor)",
        "ae_title": "DAL_PT_01",
        "floor": FLOOR_THIRD,
        "floor_level": 3,
        "site": "Dallas Main",
        "modalities": ["PT", "CT"],
        "capabilities": [
            "fdg_pet",
            "oncology",
            "whole_body",
            "skull_to_thigh",
        ],
        "status": "up",
    },
    {
        "base_room": "Nuclear Med PET Bay",
        "room": "Nuclear Med PET Bay (3rd floor)",
        "ae_title": "DAL_PT_01",
        "floor": FLOOR_THIRD,
        "floor_level": 3,
        "site": "Dallas Main",
        "modalities": ["PT"],
        "capabilities": [
            "fdg_pet",
            "oncology",
            "whole_body",
            "nuclear_medicine",
        ],
        "status": "up",
    },
    {
        "base_room": "Unit 3B Bed 12",
        "room": "Unit 3B Bed 12 (3rd floor)",
        "ae_title": "FTW_CR_PORT2",
        "floor": FLOOR_THIRD,
        "floor_level": 3,
        "site": "Fort Worth Center",
        "modalities": ["CR", "DX"],
        "capabilities": [
            "inpatient",
            "bedside",
            "portable",
            "stretcher_accessible",
        ],
        "status": "up",
    },
]


def get_all_resources() -> list[dict[str, Any]]:
    """Return copy of all configured resources without internal keys."""
    return [
        {
            "room": r["room"],
            "ae_title": r["ae_title"],
            "floor": r["floor"],
            "floor_level": r["floor_level"],
            "site": r["site"],
            "modalities": list(r["modalities"]),
            "capabilities": list(r["capabilities"]),
            "status": r["status"],
        }
        for r in RESOURCE_MASTER
    ]


def find_resource(
    room: str | None = None,
    ae_title: str | None = None,
) -> dict[str, Any] | None:
    """Lookup a resource by room (with or without floor tag) or AE title."""
    if room:
        target_tagged = with_floor_tag(room).lower()
        target_base = strip_floor_tag(room).lower()
        for res in RESOURCE_MASTER:
            if (
                res["room"].lower() == target_tagged
                or res["base_room"].lower() == target_base
            ):
                if not ae_title or res["ae_title"].lower() == ae_title.strip().lower():
                    return res
        for res in RESOURCE_MASTER:
            if (
                res["room"].lower() == target_tagged
                or res["base_room"].lower() == target_base
            ):
                return res
    if ae_title:
        target_ae = ae_title.strip().lower()
        for res in RESOURCE_MASTER:
            if res["ae_title"].lower() == target_ae:
                return res
    return None
