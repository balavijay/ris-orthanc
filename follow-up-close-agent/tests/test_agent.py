"""Integration tests for Project 6 Follow-Up & Close FastAPI + LangGraph workflow."""

from __future__ import annotations

from pathlib import Path
import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture()
def client(tmp_path: Path):
    db_file = tmp_path / "test_followup_checkpoints.db"
    app = create_app(checkpoint_db_path=str(db_file))
    with TestClient(app) as test_client:
        yield test_client


def _fleischner_payload(**overrides):
    payload = {
        "report": {
            "report_id": "RPT-2026-000007",
            "record_id": "REC-0007",
            "accession_number": "TACC2026000007",
            "findings": "Known 6 mm RLL solid pulmonary nodule is stable compared to prior.",
            "impression": "Known 6 mm right lower lobe solid pulmonary nodule; recommend CT chest without contrast in 6 months per Fleischner 2017.",
            "signed_date_time": "2026-12-08T14:00:00Z",
        },
        "order": {
            "record_id": "REC-0007",
            "accession_number": "TACC2026000007",
            "mrn": "TMRN000007",
            "study_instance_uid": "2.25.7770001",
            "modality": "CT",
            "body_site": "CHEST",
            "requested_procedure_description": "CT Chest without contrast",
            "facility_code": "DAL-01",
            "performed_end_date_time": "2026-12-08T13:00:00Z",
        },
        "patient": {
            "mrn": "TMRN000007",
            "legal_given_name": "Alex",
            "legal_family_name": "Morgan",
            "contact_preference": "SMS",
        },
        "ai_draft": {
            "model": "gpt-5",
            "overall_confidence": 0.96,
            "impression": "6 mm right lower lobe pulmonary nodule.",
        },
        "pacs_metadata": {
            "study_instance_uid": "2.25.7770001",
            "series_instance_uid": "2.25.7770001.1",
            "sop_instance_uid": "2.25.7770001.1.1",
            "modality": "CT",
            "study_date": "2026-12-08",
            "facility_id": "DAL-01",
            "accession_number": "TACC2026000007",
            "study_description": "CT Chest without contrast",
            "body_part_examined": "CHEST",
            "available": True,
            "key_image_available": True,
            "localization_available": True,
        },
        "prior_studies": [
            {"accession_number": "TACCP20260071", "prior_size": "6 mm"}
        ],
    }
    payload.update(overrides)
    return payload


def test_health_and_rules_endpoints(client: TestClient):
    h = client.get("/health")
    assert h.status_code == 200
    body = h.json()
    assert body["status"] == "ok"
    assert body["service"] == "follow-up-close-agent"
    assert body["port"] == 8092
    assert body["llm_mode"] == "rules_fallback"
    assert body["ruleset_id"] == "IFU-CONFIDENCE-POC-001"
    assert body["ruleset_version"] == "1.0.0"

    r = client.get("/api/v1/rules")
    assert r.status_code == 200
    rules = r.json()
    assert rules["ruleset"]["id"] == "IFU-CONFIDENCE-POC-001"
    assert len(rules["routing"]) == 4
    assert len(rules["hard_stops"]) == 5


def test_negation_skips_case_creation_and_duplicate_links(client: TestClient):
    # Negation -> DO_NOT_CREATE_CASE -> ends before confidence scoring
    neg_resp = client.post(
        "/api/v1/follow-ups/extract",
        json={
            "report": {
                "report_id": "RPT-NEG-1",
                "record_id": "REC-NEG-1",
                "accession_number": "ACC-NEG-1",
                "findings": "Lungs are clear. No pulmonary nodule identified.",
                "impression": "Normal chest CT. No follow-up needed.",
            },
            "patient": {"mrn": "TMRN-NEG"},
        },
    )
    assert neg_resp.status_code == 200
    neg = neg_resp.json()
    assert neg["case_creation_action"] == "DO_NOT_CREATE_CASE"
    assert neg["status"] == "NO_CASE_NEEDED"
    assert neg["extraction"]["finding_detected"] is False
    assert neg["confidence"] is None

    # Duplicate open case -> LINK_TO_EXISTING_CASE
    dup_payload = _fleischner_payload(
        existing_cases=[
            {
                "case_id": "IFFA-EXISTING-001",
                "mrn": "TMRN000007",
                "finding": "Solid pulmonary nodule",
                "guideline": "Fleischner 2017",
                "status": "open",
            }
        ]
    )
    dup_resp = client.post("/api/v1/follow-ups/extract", json=dup_payload)
    assert dup_resp.status_code == 200
    dup = dup_resp.json()
    assert dup["case_creation_action"] == "LINK_TO_EXISTING_CASE"
    assert dup["linked_case_id"] == "IFFA-EXISTING-001"


def test_guidelines_safety_rules_and_acr_categories(client: TestClient):
    # Missing interval -> needs_human_review=True
    missing_int = client.post(
        "/api/v1/follow-ups/extract",
        json={
            "report": {
                "report_id": "RPT-THY-1",
                "record_id": "REC-THY-1",
                "accession_number": "ACC-THY-1",
                "impression": "Incidental 1.2 cm right thyroid nodule; recommend ultrasound thyroid follow-up.",
            },
            "order": {"record_id": "REC-THY-1", "accession_number": "ACC-THY-1", "mrn": "TMRN-THY", "modality": "CT"},
            "patient": {"mrn": "TMRN-THY"},
        },
    )
    assert missing_int.status_code == 200
    ext = missing_int.json()["extraction"]
    assert ext["guideline"] == "ACR Incidental Thyroid"
    assert ext["needs_human_review"] is True
    assert any("interval" in r.lower() for r in ext["human_review_reasons"])

    # Conflicting sections -> Return to radiology + needs_human_review=True
    conflict = client.post(
        "/api/v1/follow-ups/extract",
        json={
            "report": {
                "report_id": "RPT-CONF-1",
                "record_id": "REC-CONF-1",
                "accession_number": "ACC-CONF-1",
                "findings": "Incidental 6 mm left adrenal nodule noted.",
                "impression": "Incidental 25 mm left adrenal nodule; recommend CT abdomen adrenal protocol in 6 months.",
            },
            "order": {"record_id": "REC-CONF-1", "accession_number": "ACC-CONF-1", "mrn": "TMRN-CONF", "modality": "CT"},
            "patient": {"mrn": "TMRN-CONF"},
        },
    )
    assert conflict.status_code == 200
    cext = conflict.json()["extraction"]
    assert cext["guideline"] == "ACR Incidental Adrenal"
    assert cext["needs_human_review"] is True
    assert cext["suggested_outcome"] == "Return to radiology"


def test_langgraph_interrupt_persistence_and_decision_gates(tmp_path: Path):
    db_file = tmp_path / "persistent_checkpoints.db"

    # 1. Start workflow on app instance 1 -> pauses at human_review interrupt()
    app1 = create_app(checkpoint_db_path=str(db_file))
    with TestClient(app1) as c1:
        res = c1.post("/api/v1/follow-ups/extract", json=_fleischner_payload())
        assert res.status_code == 200
        data = res.json()
        tid = data["thread_id"]
        assert data["status"] == "PENDING_REVIEW"
        assert data["confidence"]["confidence_band"] == "HIGH"
        assert data["confidence"]["confidence_score"] == 100.0
        assert data["extraction"]["guideline"] == "Fleischner 2017"
        assert data["extraction"]["size"] == {"value": 6, "unit": "mm"}
        assert data["extraction"]["interval"] == {"value": 6, "unit": "months"}
        assert c1.get("/health").json()["pending_cases"] == 1

    # 2. Simulate service restart with new FastAPI/SqliteSaver instance on same DB
    app2 = create_app(checkpoint_db_path=str(db_file))
    with TestClient(app2) as c2:
        # Missing evidence_reviewed -> 422
        r422 = c2.post(
            f"/api/v1/follow-ups/{tid}/decision",
            json={
                "action": "approve",
                "actor": "admin",
                "actor_role": "ADMIN",
                "expected_row_version": 1,
                "evidence_reviewed": False,
                "decision_reason": "Looks good",
            },
        )
        assert r422.status_code == 422

        # Stale row version -> 409
        r409 = c2.post(
            f"/api/v1/follow-ups/{tid}/decision",
            json={
                "action": "approve",
                "actor": "admin",
                "actor_role": "ADMIN",
                "expected_row_version": 99,
                "evidence_reviewed": True,
                "decision_reason": "Looks good",
            },
        )
        assert r409.status_code == 409

        # Valid approve resumes Command(resume=...) and runs followup_coordinator
        r200 = c2.post(
            f"/api/v1/follow-ups/{tid}/decision",
            json={
                "action": "approve",
                "actor": "admin",
                "actor_role": "ADMIN",
                "final_outcome": "Plan next visit",
                "expected_row_version": 1,
                "evidence_reviewed": True,
                "decision_reason": "Verified Fleischner 2017 6-month CT chest.",
            },
        )
        assert r200.status_code == 200
        final = r200.json()
        assert final["status"] == "scheduled"
        assert final["row_version"] == 2
        assert final["coordinator_actions"]["action_template"] == "create_follow_up_order"
        assert final["coordinator_actions"]["order_prefill"]["modality"] == "CT"
        assert c2.get("/health").json()["pending_cases"] == 0


def test_hard_stop_blocks_admin_approve_allows_radiologist_resolve(client: TestClient):
    payload = _fleischner_payload(
        signal_overrides={"source_instance_unavailable": True}
    )
    ext = client.post("/api/v1/follow-ups/extract", json=payload).json()
    tid = ext["thread_id"]
    assert ext["confidence"]["confidence_band"] == "VERY_LOW"
    assert ext["confidence"]["approval_enabled"] is False
    assert ext["confidence"]["hard_stops_triggered"][0]["id"] == "SOURCE_EVIDENCE_MISSING"

    # Admin approve blocked -> 403
    r403 = client.post(
        f"/api/v1/follow-ups/{tid}/decision",
        json={
            "action": "approve",
            "actor": "admin",
            "actor_role": "ADMIN",
            "expected_row_version": 1,
            "evidence_reviewed": True,
            "decision_reason": "Attempt override",
        },
    )
    assert r403.status_code == 403

    # Admin clinical_resolve blocked -> 403
    r_rbac = client.post(
        f"/api/v1/follow-ups/{tid}/decision",
        json={
            "action": "clinical_resolve",
            "actor": "admin",
            "actor_role": "ADMIN",
            "expected_row_version": 1,
            "evidence_reviewed": True,
            "clinical_resolution_note": "Trying clinical resolve",
        },
    )
    assert r_rbac.status_code == 403

    # Radiologist clinical_resolve succeeds -> 200
    r_ok = client.post(
        f"/api/v1/follow-ups/{tid}/decision",
        json={
            "action": "clinical_resolve",
            "actor": "elena",
            "actor_role": "RADIOLOGIST",
            "final_outcome": "Plan next visit",
            "expected_row_version": 1,
            "evidence_reviewed": True,
            "clinical_resolution_note": "Verified archived DICOM study manually; schedule 6-month CT.",
        },
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["status"] == "scheduled"


def test_score_endpoint_rescore_and_overdue_escalation_tiers(client: TestClient):
    # Stateless rescore endpoint
    sc = client.post(
        "/api/v1/follow-ups/score",
        json={
            "signals": {
                "raw_probability": 0.92,
                "report_available": True,
                "finding_agrees_but_measurement_diff_within_tolerance": True,
                "metadata": {
                    "study_instance_uid": "1.2",
                    "series_instance_uid": "1.2.1",
                    "sop_instance_uid": "1.2.1.1",
                    "modality": "CT",
                    "study_date": "2026-12-08",
                    "facility_id": "DAL-01",
                    "accession_number": "ACC1",
                    "study_description": "CT Chest",
                    "body_part_examined": "CHEST",
                },
            },
            "component_overrides": {"evidence_quality": 95, "image_quality": 90},
        },
    )
    assert sc.status_code == 200
    assert sc.json()["confidence_score"] == 95.0

    # Overdue Agent 2C escalation tiers
    ov = client.post(
        "/api/v1/overdue/evaluate",
        json={
            "as_of_date": "2026-12-20",
            "cases": [
                {"case_id": "C-GRACE", "status": "open", "urgent_flag": False, "due_date": "2026-12-18"},    # +2d (within 3d grace)
                {"case_id": "C-TIER1", "status": "open", "urgent_flag": False, "due_date": "2026-12-15"},    # +5d -> Tier 1 Coordinator
                {"case_id": "C-TIER2", "status": "open", "urgent_flag": False, "due_date": "2026-12-11"},    # +9d -> Tier 2 Referring Provider
                {"case_id": "C-TIER3", "status": "open", "urgent_flag": False, "due_date": "2026-12-01"},    # +19d -> Tier 3 Dept Lead / Quality Team
                {"case_id": "C-URG2", "status": "open", "urgent_flag": True, "due_date": "2026-12-18"},      # +2d urgent -> Tier 3
                {"case_id": "C-CLOSED", "status": "closed", "urgent_flag": False, "due_date": "2026-12-01", "closure_reason": "Declined"},
            ],
        },
    )
    assert ov.status_code == 200
    results = {r["case_id"]: r for r in ov.json()["results"]}

    assert results["C-GRACE"]["in_grace_period"] is True
    assert results["C-GRACE"]["overdue"] is False
    assert results["C-GRACE"]["escalation_level"] == 0

    assert results["C-TIER1"]["overdue"] is True
    assert results["C-TIER1"]["escalation_level"] == 1
    assert results["C-TIER1"]["escalated_to"] == "Coordinator"

    assert results["C-TIER2"]["escalation_level"] == 2
    assert results["C-TIER2"]["escalated_to"] == "Referring Provider"

    assert results["C-TIER3"]["escalation_level"] == 3
    assert results["C-TIER3"]["escalated_to"] == "Department Lead / Quality Team"

    assert results["C-URG2"]["escalation_level"] == 3
    assert results["C-URG2"]["reminder_milestone"] == "urgent_+2d"

    assert results["C-CLOSED"]["overdue"] is False
    assert results["C-CLOSED"]["escalation_level"] == 0


def test_all_guideline_families_and_reject_escalate_paths(client: TestClient):
    from app.guidelines import extract_recommendation
    from app.overdue import validate_closure_reason

    samples = [
        ("Lung-RADS 4A 9 mm RUL nodule; recommend CT chest in 3 months.", "Lung-RADS"),
        ("BI-RADS 3 probably benign left breast lesion; recommend diagnostic mammogram in 6 months.", "BI-RADS"),
        ("Bosniak IIF 18 mm right renal cyst; recommend MRI abdomen in 6 months.", "ACR Incidental Renal"),
        ("Incidental 14 mm pancreatic cyst; recommend MRCP in 12 months.", "ACR Incidental Pancreatic"),
        ("Incidental 2.2 cm hepatic lesion; recommend MRI abdomen multiphase in 6 months.", "ACR Incidental Liver"),
        ("3.8 cm infrarenal abdominal aortic aneurysm; recommend ultrasound abdominal aorta in 12 months.", "ACR Incidental Vascular"),
    ]
    for txt, expected_guideline in samples:
        ext = extract_recommendation(report_text=txt)
        assert ext["finding_detected"] is True
        assert ext["guideline"] == expected_guideline
        assert ext["interval"]["value"] is not None

    # Valid closure reasons
    for valid_reason in ("Deceased", "Moved", "Declined", "Care transferred"):
        assert validate_closure_reason(valid_reason.lower()) == valid_reason
    with pytest.raises(ValueError):
        validate_closure_reason("Unknown reason")

    # Reject decision -> awaiting_radiology (Stage 5->4 addendum request)
    rej_ext = client.post("/api/v1/follow-ups/extract", json=_fleischner_payload()).json()
    rej_tid = rej_ext["thread_id"]
    rej_resp = client.post(
        f"/api/v1/follow-ups/{rej_tid}/decision",
        json={
            "action": "reject",
            "actor": "admin",
            "actor_role": "ADMIN",
            "expected_row_version": 1,
            "evidence_reviewed": True,
            "rejection_reason_code": "MEASUREMENT_CLARIFICATION",
        },
    )
    assert rej_resp.status_code == 200
    assert rej_resp.json()["status"] == "awaiting_radiology"
    assert rej_resp.json()["coordinator_actions"]["addendum_requested"] is True

    # Escalate decision -> escalated
    esc_ext = client.post("/api/v1/follow-ups/extract", json=_fleischner_payload()).json()
    esc_tid = esc_ext["thread_id"]
    esc_resp = client.post(
        f"/api/v1/follow-ups/{esc_tid}/decision",
        json={
            "action": "escalate",
            "actor": "coord1",
            "actor_role": "SCHEDULING_COORDINATOR",
            "expected_row_version": 1,
            "escalation_reason_code": "CLINICAL_AMBIGUITY",
            "target_review_role": "RADIOLOGIST",
        },
    )
    assert esc_resp.status_code == 200
    assert esc_resp.json()["status"] == "escalated"
    assert esc_resp.json()["coordinator_actions"]["clinical_review_required"] is True

