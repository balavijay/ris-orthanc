"""Clinical NLP recommendation extractor, guideline rules, and confidence signal builder."""

from __future__ import annotations

import re
from typing import Any

from app.confidence_rules import evaluate_case_creation, is_measurement_within_tolerance


_NEGATION_PATTERNS = (
    r"\bno\s+follow[- ]?up\s+(?:is\s+)?(?:needed|required|recommended|indicated|warranted)\b",
    r"\bno\s+further\s+(?:imaging|follow[- ]?up|evaluation|workup)\s+(?:is\s+)?(?:needed|required|recommended|indicated)\b",
    r"\bdoes\s+not\s+require\s+(?:follow[- ]?up|further\s+imaging)\b",
    r"\bno\s+(?:actionable\s+)?incidental\s+finding(?:s)?\b",
    r"\bno\s+suspicious\s+(?:nodule|lesion|mass|finding)\b",
    r"\bnegative\s+for\s+incidental\s+finding(?:s)?\b",
    r"\broutine\s+screening\s+only\b",
)

_POSITIVE_FOLLOWUP_PATTERNS = (
    r"\brecommend(?:ed|s)?\b",
    r"\bfollow[- ]?up\b",
    r"\brepeat\b",
    r"\bsurveillance\b",
    r"\bin\s+\d+\s*(?:-\s*\d+\s*)?(?:day|days|week|weeks|month|months|year|years)\b",
    r"\bplanned\s+\d+",
    r"\badvise[ds]?\b",
    r"\bsuggest(?:ed|s)?\b",
)

_SIZE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(?:x\s*\d+(?:\.\d+)?\s*)?(mm|cm)\b",
    re.IGNORECASE,
)

_INTERVAL_RE = re.compile(
    r"(?:(\d+)\s*(?:-\s*\d+\s*)?|\bin\s+(\d+)\s*)(day|days|week|weeks|month|months|year|years)\b",
    re.IGNORECASE,
)

_URGENT_PATTERNS = (
    r"\burgent\b",
    r"\bstat\b",
    r"\bimmediate(?:ly)?\b",
    r"\bsuspicious\s+for\s+malignancy\b",
    r"\bhigh\s+suspicion\b",
    r"\blung-?rads\s*4[abx]?\b",
    r"\bbi-?rads\s*[45]\b",
    r"\bexpanding\b",
    r"\brupture\b",
    r"\baortic\s+aneurysm\b",
)

_GUIDELINE_CATALOG: list[dict[str, Any]] = [
    {
        "name": "Lung-RADS",
        "patterns": (r"\blung-?rads\b", r"\bscreening\s+(?:ldct|low[- ]dose\s+ct)\b"),
        "default_finding": "Pulmonary nodule (Lung-RADS)",
        "default_next_exam": "CT chest without contrast",
        "default_modality": "CT",
    },
    {
        "name": "Fleischner 2017",
        "patterns": (
            r"\bfleischner\b",
            r"\bpulmonary\s+nodule\b",
            r"\blung\s+nodule\b",
            r"\bground[- ]glass\s+nodule\b",
            r"\bsubsolid\s+nodule\b",
            r"\bpart[- ]solid\s+nodule\b",
            r"\brll\s+nodule\b",
            r"\brul\s+nodule\b",
            r"\blll\s+nodule\b",
            r"\blul\s+nodule\b",
            r"\brml\s+nodule\b",
        ),
        "default_finding": "Solid pulmonary nodule",
        "default_next_exam": "CT chest without contrast",
        "default_modality": "CT",
    },
    {
        "name": "BI-RADS",
        "patterns": (r"\bbi-?rads\b", r"\bbreast\s+(?:mass|lesion|calcification|density)\b", r"\bmammogram\b"),
        "default_finding": "Breast finding (BI-RADS)",
        "default_next_exam": "Diagnostic mammogram / breast ultrasound",
        "default_modality": "MG",
    },
    {
        "name": "ACR Incidental Thyroid",
        "patterns": (r"\bthyroid\s+(?:nodule|lesion|incidentaloma)\b", r"\bti-?rads\b"),
        "default_finding": "Incidental thyroid nodule",
        "default_next_exam": "Ultrasound thyroid",
        "default_modality": "US",
    },
    {
        "name": "ACR Incidental Adrenal",
        "patterns": (r"\badrenal\s+(?:nodule|adenoma|mass|lesion|incidentaloma)\b",),
        "default_finding": "Incidental adrenal nodule",
        "default_next_exam": "CT abdomen adrenal protocol (non-contrast / washout)",
        "default_modality": "CT",
    },
    {
        "name": "ACR Incidental Renal",
        "patterns": (r"\brenal\s+(?:cyst|mass|lesion|nodule)\b", r"\bbosniak\b"),
        "default_finding": "Incidental renal lesion",
        "default_next_exam": "MRI abdomen with and without contrast",
        "default_modality": "MR",
    },
    {
        "name": "ACR Incidental Pancreatic",
        "patterns": (r"\bpancreatic\s+(?:cyst|lesion|ipmn|mass|duct)\b",),
        "default_finding": "Incidental pancreatic cyst",
        "default_next_exam": "MRI abdomen / MRCP",
        "default_modality": "MR",
    },
    {
        "name": "ACR Incidental Liver",
        "patterns": (r"\bhepatic\s+(?:lesion|hemangioma|cyst|nodule|mass)\b", r"\bliver\s+(?:lesion|nodule|mass)\b", r"\bli-?rads\b"),
        "default_finding": "Incidental hepatic lesion",
        "default_next_exam": "MRI abdomen multiphase with contrast",
        "default_modality": "MR",
    },
    {
        "name": "ACR Incidental Vascular",
        "patterns": (r"\baortic\s+aneurysm\b", r"\baaa\b", r"\baortic\s+ectasia\b", r"\bvascular\s+aneurysm\b"),
        "default_finding": "Incidental abdominal aortic aneurysm / ectasia",
        "default_next_exam": "Ultrasound abdominal aorta",
        "default_modality": "US",
    },
]

_LOCATION_PATTERNS: list[tuple[str, str]] = [
    (r"\bright\s+lower\s+lobe\b|\brll\b", "Right lower lobe"),
    (r"\bright\s+upper\s+lobe\b|\brul\b", "Right upper lobe"),
    (r"\bright\s+middle\s+lobe\b|\brml\b", "Right middle lobe"),
    (r"\bleft\s+lower\s+lobe\b|\blll\b", "Left lower lobe"),
    (r"\bleft\s+upper\s+lobe\b|\blul\b", "Left upper lobe"),
    (r"\bleft\s+adrenal\b", "Left adrenal gland"),
    (r"\bright\s+adrenal\b", "Right adrenal gland"),
    (r"\badrenal\b", "Adrenal gland"),
    (r"\bright\s+(?:kidney|renal)\b", "Right kidney"),
    (r"\bleft\s+(?:kidney|renal)\b", "Left kidney"),
    (r"\bpancrea(?:s|tic)\s+(?:head|body|tail)\b|\bpancrea(?:s|tic)\b", "Pancreas"),
    (r"\bright\s+thyroid\s+lobe\b|\bleft\s+thyroid\s+lobe\b|\bthyroid\b", "Thyroid"),
    (r"\bright\s+hepatic\s+lobe\b|\bleft\s+hepatic\s+lobe\b|\bliver\b|\bhepatic\b", "Liver"),
    (r"\binfrarenal\s+(?:abdominal\s+)?aorta\b|\babdominal\s+aorta\b|\bthoracic\s+aorta\b", "Aorta"),
    (r"\bright\s+breast\b", "Right breast"),
    (r"\bleft\s+breast\b", "Left breast"),
]


def _split_sentences_with_spans(text: str) -> list[tuple[int, int, str]]:
    spans: list[tuple[int, int, str]] = []
    if not text:
        return spans
    for match in re.finditer(r"[^.!?\n]+(?:[.!?]+|\n|$)", text):
        raw = match.group(0)
        stripped = raw.strip()
        if not stripped:
            continue
        lead_ws = len(raw) - len(raw.lstrip())
        start = match.start() + lead_ws
        end = start + len(stripped)
        spans.append((start, end, stripped))
    return spans


def _compose_report_text(report: dict[str, Any] | None, report_text: str | None) -> str:
    if report_text and report_text.strip():
        return report_text.strip()
    if not report:
        return ""
    if str(report.get("full_text") or "").strip():
        return str(report["full_text"]).strip()
    parts: list[str] = []
    for key in ("clinical_history", "technique", "findings", "impression"):
        val = str(report.get(key) or "").strip()
        if val:
            parts.append(val)
    if str(report.get("recommendation") or "").strip():
        parts.append(str(report["recommendation"]).strip())
    return "\n".join(parts)


def _detect_guideline(text: str) -> dict[str, Any] | None:
    for item in _GUIDELINE_CATALOG:
        if any(re.search(pat, text, re.IGNORECASE) for pat in item["patterns"]):
            return item
    return None


def _extract_size(text: str) -> dict[str, Any]:
    match = _SIZE_RE.search(text)
    if not match:
        return {"value": None, "unit": None}
    val = float(match.group(1))
    unit = match.group(2).lower()
    if val.is_integer():
        val_out: int | float = int(val)
    else:
        val_out = val
    return {"value": val_out, "unit": unit}


def _size_to_mm(size_obj: dict[str, Any] | None) -> float | None:
    if not size_obj or size_obj.get("value") is None:
        return None
    val = float(size_obj["value"])
    unit = str(size_obj.get("unit") or "mm").lower()
    return val * 10.0 if unit == "cm" else val


def _extract_interval(text: str) -> dict[str, Any]:
    # Handle ranges like "6-12 month" -> take lower bound (6) for earliest safe follow-up
    match = _INTERVAL_RE.search(text)
    if not match:
        return {"value": None, "unit": None}
    num_str = match.group(1) or match.group(2)
    unit_raw = match.group(3).lower()
    unit_norm = {
        "day": "days",
        "days": "days",
        "week": "weeks",
        "weeks": "weeks",
        "month": "months",
        "months": "months",
        "year": "years",
        "years": "years",
    }.get(unit_raw, unit_raw)
    return {"value": int(num_str), "unit": unit_norm}


def _extract_location(text: str) -> str:
    for pat, label in _LOCATION_PATTERNS:
        if re.search(pat, text, re.IGNORECASE):
            return label
    return ""


def _extract_next_exam(text: str, guideline_entry: dict[str, Any] | None) -> tuple[str, str]:
    lower = text.lower()
    if re.search(r"\bmrcp\b|\bmri\b.*\bpancrea", lower):
        return "MRI abdomen / MRCP", "MR"
    if re.search(r"\bmri\b", lower):
        if "abdomen" in lower or "liver" in lower or "renal" in lower:
            return "MRI abdomen with and without contrast", "MR"
        return "MRI follow-up", "MR"
    if re.search(r"\b(?:ultrasound|sonogram|us)\b", lower):
        if "thyroid" in lower:
            return "Ultrasound thyroid", "US"
        if "aorta" in lower or "aneurysm" in lower:
            return "Ultrasound abdominal aorta", "US"
        if "breast" in lower:
            return "Breast ultrasound", "US"
        return "Ultrasound follow-up", "US"
    if re.search(r"\bmammogram\b|\bmammography\b", lower):
        return "Diagnostic mammogram", "MG"
    if re.search(r"\bct\b|\bldct\b", lower):
        if "without contrast" in lower or "non-contrast" in lower or "low-dose" in lower or "ldct" in lower:
            if "chest" in lower or "lung" in lower or "pulmonary" in lower or "nodule" in lower:
                return "CT chest without contrast", "CT"
            return "CT without contrast", "CT"
        if "adrenal" in lower:
            return "CT abdomen adrenal protocol", "CT"
        if "chest" in lower or "lung" in lower or "pulmonary" in lower or "nodule" in lower:
            return "CT chest without contrast", "CT"
        if "abdomen" in lower:
            return "CT abdomen with contrast", "CT"
        return "CT follow-up", "CT"
    if guideline_entry:
        return guideline_entry["default_next_exam"], guideline_entry["default_modality"]
    return "", ""


def _extract_comparison(
    text: str,
    prior_studies: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    lower = text.lower()
    status = "unknown"
    if re.search(r"\b(?:unchanged|stable)\b", lower):
        status = "stable"
    elif re.search(r"\b(?:enlarged|increased|larger|growth|worsened|worse|progressive)\b", lower):
        status = "worse"
    elif re.search(r"\b(?:decreased|smaller|improved|resolving)\b", lower):
        status = "improved"
    elif re.search(r"\b(?:new|newly\s+identified|incidental)\b", lower):
        status = "new"

    prior_accession = None
    prior_size = None
    if prior_studies:
        first_prior = prior_studies[0]
        prior_accession = first_prior.get("accession_number") or first_prior.get("prior_accession")
        prior_size = first_prior.get("prior_size") or first_prior.get("size")
    return {
        "status": status,
        "prior_accession": prior_accession,
        "prior_size": prior_size,
    }


def _detect_section_conflict(report: dict[str, Any] | None, ai_draft: dict[str, Any] | None) -> list[str]:
    reasons: list[str] = []
    if not report:
        return reasons
    findings_txt = str(report.get("findings") or "").strip()
    impression_txt = str(report.get("impression") or "").strip()
    if findings_txt and impression_txt:
        f_neg = bool(re.search(r"\bno\s+(?:pulmonary\s+nodule|mass|lesion|abnormality|follow[- ]?up)\b", findings_txt, re.I))
        i_pos = bool(re.search(r"\brecommend(?:ed|s)?\b|\bfollow[- ]?up\b", impression_txt, re.I)) and bool(
            _detect_guideline(impression_txt)
        )
        i_neg = any(re.search(p, impression_txt, re.I) for p in _NEGATION_PATTERNS)
        f_pos = bool(re.search(r"\brecommend(?:ed|s)?\b|\bfollow[- ]?up\b", findings_txt, re.I)) and bool(
            _detect_guideline(findings_txt)
        )
        if (f_neg and i_pos) or (i_neg and f_pos):
            reasons.append("Conflicting findings and impression sections regarding follow-up finding.")

        f_size = _size_to_mm(_extract_size(findings_txt))
        i_size = _size_to_mm(_extract_size(impression_txt))
        if f_size is not None and i_size is not None and not is_measurement_within_tolerance(f_size, i_size):
            reasons.append(
                f"Conflicting measurement between findings ({f_size} mm) and impression ({i_size} mm)."
            )

    if ai_draft and str(ai_draft.get("recommendation") or "").strip():
        ai_rec = str(ai_draft["recommendation"]).strip()
        if any(re.search(p, impression_txt, re.I) for p in _NEGATION_PATTERNS) and any(
            re.search(p, ai_rec, re.I) for p in _POSITIVE_FOLLOWUP_PATTERNS
        ):
            reasons.append("AI draft recommends follow-up while signed report explicitly states no follow-up needed.")
    return reasons


def extract_recommendation(
    *,
    report: dict[str, Any] | None = None,
    report_text: str | None = None,
    order: dict[str, Any] | None = None,
    patient: dict[str, Any] | None = None,
    ai_draft: dict[str, Any] | None = None,
    prior_studies: list[dict[str, Any]] | None = None,
    existing_cases: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Extract 6-field follow-up recommendation, evidence span, guideline, and safety flags."""
    full_text = _compose_report_text(report, report_text)
    sentences = _split_sentences_with_spans(full_text)

    # Identify candidate evidence sentence(s)
    best_span: tuple[int, int, str] | None = None
    best_score = -1
    for start, end, sent in sentences:
        score = 0
        has_pos = any(re.search(p, sent, re.I) for p in _POSITIVE_FOLLOWUP_PATTERNS)
        has_neg = any(re.search(p, sent, re.I) for p in _NEGATION_PATTERNS)
        has_guide = _detect_guideline(sent) is not None
        has_size = _SIZE_RE.search(sent) is not None
        if has_pos:
            score += 3
        if has_guide:
            score += 3
        if has_size:
            score += 2
        if has_neg:
            score += 2
        if score > best_score:
            best_score = score
            best_span = (start, end, sent)

    if best_span is None:
        evidence_span = {"start": 0, "end": len(full_text), "text": full_text}
    else:
        evidence_span = {"start": best_span[0], "end": best_span[1], "text": best_span[2]}

    ev_text = evidence_span["text"]

    # Determine negation vs actionable follow-up
    has_explicit_negation = any(re.search(p, full_text, re.I) for p in _NEGATION_PATTERNS)
    positive_sents = [
        sent for _, _, sent in sentences
        if any(re.search(p, sent, re.I) for p in _POSITIVE_FOLLOWUP_PATTERNS)
        and not any(re.search(p, sent, re.I) for p in _NEGATION_PATTERNS)
        and (_detect_guideline(sent) is not None or _SIZE_RE.search(sent) is not None or "follow" in sent.lower())
    ]

    guideline_entry = _detect_guideline(ev_text) or _detect_guideline(full_text)
    conflict_reasons = _detect_section_conflict(report, ai_draft)

    if has_explicit_negation and not positive_sents:
        # Negation safety rule -> DO_NOT_CREATE_CASE
        return {
            "finding_detected": False,
            "duplicated_case": False,
            "linked_case_id": None,
            "case_creation_action": evaluate_case_creation(False, False),
            "finding": None,
            "location": None,
            "size": {"value": None, "unit": None},
            "next_exam": None,
            "next_exam_modality": None,
            "interval": {"value": None, "unit": None},
            "action": "No further action",
            "suggested_outcome": "No further action",
            "guideline": guideline_entry["name"] if guideline_entry else None,
            "evidence_span": evidence_span,
            "comparison": _extract_comparison(full_text, prior_studies),
            "urgent_flag": False,
            "needs_human_review": False,
            "human_review_reasons": [],
            "section_conflict": bool(conflict_reasons),
        }

    # Check if any actionable finding or recommendation exists
    has_actionable = bool(positive_sents) or (
        guideline_entry is not None
        and not any(re.search(p, ev_text, re.I) for p in _NEGATION_PATTERNS)
    )
    if not has_actionable:
        return {
            "finding_detected": False,
            "duplicated_case": False,
            "linked_case_id": None,
            "case_creation_action": evaluate_case_creation(False, False),
            "finding": None,
            "location": None,
            "size": {"value": None, "unit": None},
            "next_exam": None,
            "next_exam_modality": None,
            "interval": {"value": None, "unit": None},
            "action": "No further action",
            "suggested_outcome": "No further action",
            "guideline": None,
            "evidence_span": evidence_span,
            "comparison": _extract_comparison(full_text, prior_studies),
            "urgent_flag": False,
            "needs_human_review": False,
            "human_review_reasons": [],
            "section_conflict": False,
        }

    target_text = " ".join(positive_sents) if positive_sents else full_text
    finding = guideline_entry["default_finding"] if guideline_entry else "Incidental finding requiring follow-up"
    location = _extract_location(target_text) or _extract_location(full_text)
    size = _extract_size(target_text)
    if size["value"] is None:
        size = _extract_size(full_text)
    interval = _extract_interval(target_text)
    if interval["value"] is None:
        interval = _extract_interval(full_text)
    next_exam, next_modality = _extract_next_exam(target_text + " " + full_text, guideline_entry)
    comparison = _extract_comparison(full_text, prior_studies)
    urgent_flag = any(re.search(p, full_text, re.I) for p in _URGENT_PATTERNS) or bool(
        (report or {}).get("critical_finding_flag")
    )

    human_review_reasons: list[str] = list(conflict_reasons)
    if interval["value"] is None:
        human_review_reasons.append("Missing follow-up interval in recommendation text.")
    if not next_exam:
        human_review_reasons.append("Recommended follow-up exam modality/procedure unclear.")
    if guideline_entry is None:
        human_review_reasons.append("No matching clinical follow-up guideline (Fleischner/ACR/Lung-RADS/BI-RADS).")

    if urgent_flag:
        suggested_outcome = "Escalate"
        action_text = "Urgent clinical escalation / expedited follow-up"
    elif conflict_reasons:
        suggested_outcome = "Return to radiology"
        action_text = "Clarify conflicting report recommendation via radiology addendum"
    else:
        suggested_outcome = "Plan next visit"
        action_text = (
            f"Schedule {next_exam} in {interval['value']} {interval['unit']}"
            if next_exam and interval["value"] is not None
            else f"Plan follow-up {next_exam or 'imaging'}"
        )

    # Duplicate case detection against existing open/scheduled cases
    duplicated_case = False
    linked_case_id: str | None = None
    mrn = str((patient or {}).get("mrn") or (order or {}).get("mrn") or "").strip()
    for existing in existing_cases or []:
        ex_status = str(existing.get("status") or "").strip().lower()
        if ex_status in {"closed", "completed"}:
            continue
        ex_mrn = str(existing.get("mrn") or "").strip()
        ex_finding = str(existing.get("finding") or "").strip().lower()
        ex_guideline = str(existing.get("guideline") or "").strip().lower()
        same_mrn = (not mrn or not ex_mrn or mrn == ex_mrn)
        same_finding = (
            ex_finding == finding.lower()
            or (guideline_entry and ex_guideline == guideline_entry["name"].lower())
        )
        if same_mrn and same_finding:
            duplicated_case = True
            linked_case_id = existing.get("case_id")
            break

    case_creation_action = evaluate_case_creation(True, duplicated_case)

    return {
        "finding_detected": True,
        "duplicated_case": duplicated_case,
        "linked_case_id": linked_case_id,
        "case_creation_action": case_creation_action,
        "finding": finding,
        "location": location or "Unspecified",
        "size": size,
        "next_exam": next_exam or "Clinical follow-up review",
        "next_exam_modality": next_modality or str((order or {}).get("modality") or "CT"),
        "interval": interval,
        "action": action_text,
        "suggested_outcome": suggested_outcome,
        "guideline": guideline_entry["name"] if guideline_entry else None,
        "evidence_span": evidence_span,
        "comparison": comparison,
        "urgent_flag": urgent_flag,
        "needs_human_review": len(human_review_reasons) > 0,
        "human_review_reasons": human_review_reasons,
        "section_conflict": bool(conflict_reasons),
    }


def derive_confidence_signals(
    *,
    extraction: dict[str, Any],
    report: dict[str, Any] | None = None,
    order: dict[str, Any] | None = None,
    patient: dict[str, Any] | None = None,
    ai_draft: dict[str, Any] | None = None,
    acquire_check: dict[str, Any] | None = None,
    pacs_metadata: dict[str, Any] | None = None,
    prior_studies: list[dict[str, Any]] | None = None,
    signal_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Auto-derive the 7 YAML confidence signal inputs from clinical/PACS/order context."""
    rep = report or {}
    ord_d = order or {}
    pat = patient or {}
    draft = ai_draft or {}
    acq = acquire_check or {}
    pacs = pacs_metadata or {}

    # 1. model_confidence (raw_probability in 0..1)
    raw_prob = draft.get("overall_confidence")
    if raw_prob is None:
        if extraction.get("finding_detected") and not extraction.get("needs_human_review"):
            raw_prob = 0.93
        elif extraction.get("finding_detected"):
            raw_prob = 0.80
        else:
            raw_prob = 0.90
    else:
        raw_prob = float(raw_prob)
        if raw_prob > 1.0:
            raw_prob = raw_prob / 100.0

    # 2. evidence_quality signals
    ev_span = extraction.get("evidence_span") or {}
    source_unavailable = bool(pacs.get("source_instance_unavailable")) or (
        pacs.get("available") is False
    )
    no_key_image = pacs.get("key_image_available") is False
    loc_val = str(extraction.get("location") or "").strip().lower()
    no_localization = (
        pacs.get("localization_available") is False
        or (not loc_val or loc_val == "unspecified")
    )
    finding_lower = str(extraction.get("finding") or "").lower()
    expects_measurement = any(
        w in finding_lower for w in ("nodule", "cyst", "mass", "lesion", "aneurysm")
    )
    size_val = (extraction.get("size") or {}).get("value")
    measurement_missing = expects_measurement and size_val is None

    # 3. image_quality signals
    acq_qc = (acq.get("payload") or {}).get("acquisition_qc") if isinstance(acq.get("payload"), dict) else {}
    qc_result = str(acq.get("qc_result") or (acq_qc or {}).get("result") or "PASS").upper()
    qc_notes = str(ord_d.get("tech_notes") or " ".join((acq_qc or {}).get("issues") or [])).lower()
    severe_motion = "severe motion" in qc_notes or "non-diagnostic" in qc_notes or qc_result == "FAIL"
    moderate_motion = (not severe_motion) and (
        "motion" in qc_notes or "artifact" in qc_notes or qc_result == "WARN"
    )
    incomplete_coverage = "incomplete" in qc_notes or "clipped" in qc_notes
    required_series_missing = "missing series" in qc_notes

    # 4. metadata_completeness (6 required + 3 optional)
    study_uid = str(pacs.get("study_instance_uid") or ord_d.get("study_instance_uid") or "").strip()
    series_uid = str(pacs.get("series_instance_uid") or ord_d.get("series_instance_uid") or "").strip()
    sop_uid = str(pacs.get("sop_instance_uid") or ord_d.get("sop_instance_uid") or "").strip()
    modality = str(pacs.get("modality") or ord_d.get("modality") or "").strip()
    study_date = str(
        pacs.get("study_date")
        or ord_d.get("performed_end_date_time")
        or ord_d.get("order_date_time")
        or rep.get("signed_date_time")
        or ""
    ).strip()
    facility_id = str(
        pacs.get("facility_id")
        or ord_d.get("facility_code")
        or ord_d.get("facility_id")
        or ""
    ).strip()
    accession_number = str(
        pacs.get("accession_number")
        or ord_d.get("accession_number")
        or rep.get("accession_number")
        or ""
    ).strip()
    study_description = str(
        pacs.get("study_description")
        or ord_d.get("requested_procedure_description")
        or ""
    ).strip()
    body_part_examined = str(
        pacs.get("body_part_examined")
        or ord_d.get("body_site")
        or ""
    ).strip()

    # 5. image_report_agreement
    report_available = bool(
        str(rep.get("findings") or "").strip()
        or str(rep.get("impression") or "").strip()
        or str(rep.get("full_text") or "").strip()
        or str(ev_span.get("text") or "").strip()
    )
    report_size_mm = _size_to_mm(extraction.get("size"))
    ai_text = " ".join(
        [
            str(draft.get("impression") or ""),
            str(draft.get("recommendation") or ""),
            str(draft.get("summary") or ""),
        ]
    ).strip()
    ai_size_mm = _size_to_mm(_extract_size(ai_text)) if ai_text else None
    report_conflicts = bool(extraction.get("section_conflict"))
    if ai_size_mm is not None and report_size_mm is not None and not is_measurement_within_tolerance(ai_size_mm, report_size_mm):
        report_conflicts = True

    # 6. rule_applicability
    if not extraction.get("guideline"):
        rule_status = "finding_supported_but_no_followup_rule_matches"
    elif (extraction.get("interval") or {}).get("value") is None:
        rule_status = "supported_finding_but_followup_rule_requires_missing_context"
    elif extraction.get("needs_human_review"):
        rule_status = "supported_finding_with_minor_context_gap"
    else:
        rule_status = "exact_supported_finding_and_complete_required_context"

    # 7. identity_integrity
    mrns = {
        str(x).strip()
        for x in (pat.get("mrn"), ord_d.get("mrn"), rep.get("mrn"), pacs.get("mrn"))
        if x is not None and str(x).strip()
    }
    accs = {
        str(x).strip()
        for x in (ord_d.get("accession_number"), rep.get("accession_number"), pacs.get("accession_number"))
        if x is not None and str(x).strip()
    }
    uids = {
        str(x).strip()
        for x in (ord_d.get("study_instance_uid"), pacs.get("study_instance_uid"))
        if x is not None and str(x).strip()
    }
    id_conflict = len(mrns) > 1 or len(accs) > 1 or len(uids) > 1

    signals: dict[str, Any] = {
        "raw_probability": round(raw_prob, 4),
        "no_key_image": no_key_image,
        "no_localization": no_localization,
        "measurement_expected_but_missing": measurement_missing,
        "finding_spans_multiple_series_without_consistent_localization": False,
        "source_instance_unavailable": source_unavailable,
        "severe_motion_or_artifact": severe_motion,
        "moderate_motion_or_artifact": moderate_motion,
        "incomplete_anatomic_coverage": incomplete_coverage,
        "required_series_missing": required_series_missing,
        "unsupported_reconstruction_or_series": False,
        "metadata": {
            "study_instance_uid": study_uid,
            "series_instance_uid": series_uid,
            "sop_instance_uid": sop_uid,
            "modality": modality,
            "study_date": study_date,
            "facility_id": facility_id,
            "accession_number": accession_number,
            "study_description": study_description,
            "body_part_examined": body_part_examined,
        },
        "report_available": report_available,
        "ai_size_mm": ai_size_mm,
        "report_size_mm": report_size_mm,
        "report_explicitly_conflicts_with_ai": report_conflicts,
        "rule_applicability_status": rule_status,
        "identifier_mismatch_or_patient_conflict": id_conflict,
        "ood_flag": False,
        "model_monitoring_status": "NORMAL",
        "model_version_status": "ACTIVE",
        "available_prior_materially_contradicts_current_ai_summary": False,
        "two_or_more_models_produce_materially_conflicting_findings": False,
    }

    if signal_overrides:
        for key, value in signal_overrides.items():
            if key == "metadata" and isinstance(value, dict):
                signals["metadata"].update(value)
            else:
                signals[key] = value

    return signals
