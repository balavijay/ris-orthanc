"""Comprehensive pytest suite for Project 4 Order & Access Agent."""

from __future__ import annotations

from pathlib import Path
import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture()
def client(tmp_path: Path):
    db_file = tmp_path / "test_checkpoints.db"
    app = create_app(checkpoint_db_path=str(db_file))
    with TestClient(app) as test_client:
        yield test_client


def _base_ct_order(**overrides):
    order = {
        "record_id": "REC-1001",
        "accession_number": "ACC-20261216-1001",
        "mrn": "MRN001",
        "patient_name": "Doe^Jane",
        "dob": "1980-05-15",
        "sex": "F",
        "modality": "CT",
        "procedure_code": "71260",
        "procedure_description": "CT Chest w/ IV Contrast",
        "body_site": "Chest",
        "contrast_planned": "Y",
        "clinical_indication": "Suspected pulmonary embolism with acute chest pain",
        "referring_physician": "Dr. Alice Smith",
        "priority": "Routine",
        "allergy_status": "NKDA",
        "egfr": 78,
        "contact_preference": "SMS",
    }
    order.update(overrides)
    return order


def test_health_and_resources_endpoints(client: TestClient):
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "order-access-agent"
    assert body["port"] == 8090
    assert body["llm_mode"] in {"openai", "rules_fallback"}
    assert body["llm_model"] == "gpt-5"
    assert isinstance(body["openai_configured"], bool)
    assert body["checkpointer"] == "sqlite"
    assert body["resource_count"] == 19
    assert body["pending_proposals"] == 0

    res_resp = client.get("/api/v1/resources")
    assert res_resp.status_code == 200
    resources = res_resp.json()["resources"]
    assert len(resources) == 19
    rooms = {r["room"] for r in resources}
    assert "ED CT Scanner 1 (ground floor)" in rooms
    assert "CT Room 2 (1st floor)" in rooms
    assert "Ultrasound Room 1 (2nd floor)" in rooms
    assert "PET/CT Suite 1 (3rd floor)" in rooms
    for r in resources:
        assert r["room"].endswith(f"({r['floor']})")
        assert r["floor"] in {"ground floor", "1st floor", "2nd floor", "3rd floor"}


def test_referral_completeness_contrast_missing_and_duplicates(client: TestClient):
    incomplete_order = _base_ct_order(
        record_id="REC-INCOMPLETE",
        accession_number="ACC-INC-01",
        contrast_planned="Y",
        allergy_status="",
        clinical_indication="",
    )
    resp = client.post(
        "/api/v1/schedule/propose",
        json={
            "order": incomplete_order,
            "target_date": "2026-12-20",
            "patient_recent_orders": [
                {
                    "record_id": "REC-OLD",
                    "accession_number": "ACC-OLD-99",
                    "modality": "CT",
                    "body_site": "Chest",
                    "procedure_code": "71260",
                    "order_status": "Completed",
                }
            ],
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    comp = data["completeness"]
    assert comp["status"] == "incomplete"
    assert "clinical indication" in comp["missing_items"]
    assert "allergy_status (required for contrast)" in comp["missing_items"]
    assert comp["acr_appropriateness_score"] <= 4
    assert comp["prior_auth_required"] is True
    assert comp["auth_status"] == "pending"
    assert len(comp["duplicate_warnings"]) == 1
    assert comp["referrer_query"] is not None
    assert "Dr. Alice Smith" in comp["referrer_query"]

    prep = data["preparation"]
    assert prep["readiness_status"] == "not_ready"
    assert prep["escalation_required"] is True


def test_floor_proximity_scoring_stat_and_wheelchair_prefer_ground_floor(client: TestClient):
    stat_ct = _base_ct_order(
        record_id="REC-STAT-01",
        accession_number="ACC-STAT-01",
        priority="STAT",
        wheelchair=True,
        ed_patient=True,
    )
    resp = client.post(
        "/api/v1/schedule/propose",
        json={"order": stat_ct, "target_date": "2026-12-20"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["completeness"]["prior_auth_required"] is False
    assert data["completeness"]["auth_status"] == "not_required"
    slot = data["proposed_slot"]
    assert slot["floor"] == "ground floor"
    assert "(ground floor)" in slot["room"]
    assert slot["score"] >= 85
    assert len(data["alternative_slots"]) == 2


def test_conflict_avoidance_avoids_occupied_slots_and_ae_titles(client: TestClient):
    # Occupy 07:00 and 07:30 on ED CT Scanner 1 (ground floor) & DAL_CT_ED1
    occupied = [
        {
            "date": "2026-12-21",
            "time": "07:00",
            "room": "ED CT Scanner 1 (ground floor)",
            "ae_title": "DAL_CT_ED1",
        },
        {
            "date": "2026-12-21",
            "time": "07:30",
            "room": "ED CT Suite 1 (ground floor)",
            "ae_title": "DAL_CT_ED1",
        },
        {
            "date": "2026-12-21",
            "time": "07:00",
            "room": "Main CT Suite 1 (1st floor)",
            "ae_title": "DAL_CT_01",
        },
        {
            "date": "2026-12-21",
            "time": "07:00",
            "room": "CT Room 2 (1st floor)",
            "ae_title": "FTW_CT_02",
        },
    ]
    resp = client.post(
        "/api/v1/schedule/propose",
        json={
            "order": _base_ct_order(priority="STAT", ed_patient=True),
            "target_date": "2026-12-21",
            "occupied_slots": occupied,
        },
    )
    assert resp.status_code == 200
    slot = resp.json()["proposed_slot"]
    assert not (slot["time"] == "07:00" and slot["ae_title"] == "DAL_CT_ED1")
    assert not (slot["time"] == "07:30" and slot["ae_title"] == "DAL_CT_ED1")
    assert not (slot["time"] == "07:00" and slot["room"] == "Main CT Suite 1 (1st floor)")
    assert not (slot["time"] == "07:00" and slot["room"] == "CT Room 2 (1st floor)")


def test_patient_preparation_contrast_allergy_egfr_and_mri_safety(client: TestClient):
    allergic_ct = _base_ct_order(
        record_id="REC-ALLERGY",
        allergy_status="Iodinated contrast dye hives",
        egfr=25,
        metformin=True,
    )
    ct_resp = client.post(
        "/api/v1/schedule/propose",
        json={"order": allergic_ct, "target_date": "2026-12-22"},
    )
    assert ct_resp.status_code == 200
    prep = ct_resp.json()["preparation"]
    assert prep["contrast_premed_required"] is True
    assert prep["escalation_required"] is True
    assert prep["readiness_status"] == "not_ready"
    assert any("metformin" in instr.lower() for instr in prep["prep_instructions"])
    assert len(prep["reminder_schedule"]) == 2
    assert {r["offset_hours"] for r in prep["reminder_schedule"]} == {72, 24}

    mri_order = _base_ct_order(
        record_id="REC-MRI-01",
        accession_number="ACC-MRI-01",
        modality="MR",
        procedure_code="70553",
        procedure_description="MRI Brain w/ & w/o Contrast",
        body_site="Brain",
        clinical_indication="Acute stroke workup",
        allergy_status="NKDA",
        egfr=88,
        implants_or_devices="MR-conditional cardiac pacemaker",
        claustrophobia=True,
    )
    mr_resp = client.post(
        "/api/v1/schedule/propose",
        json={"order": mri_order, "target_date": "2026-12-22"},
    )
    assert mr_resp.status_code == 200
    mr_data = mr_resp.json()
    assert mr_data["proposed_slot"]["floor"] == "1st floor"
    assert mr_data["preparation"]["readiness_status"] == "at_risk"
    assert any("mri" in instr.lower() for instr in mr_data["preparation"]["prep_instructions"])
    assert any("pacemaker" in item.lower() for item in mr_data["preparation"]["outstanding_items"])


def test_interrupt_and_resume_confirm_modify_reject(client: TestClient):
    # 1. Confirm flow
    p1 = client.post(
        "/api/v1/schedule/propose",
        json={"order": _base_ct_order(record_id="REC-CONF"), "target_date": "2026-12-23"},
    ).json()
    assert p1["status"] == "PENDING_CONFIRMATION"
    assert len(p1["audit_trace"]) == 4
    assert client.get("/health").json()["pending_proposals"] == 1

    d1 = client.post(
        f"/api/v1/proposals/{p1['thread_id']}/decision",
        json={"decision": "confirm", "actor": "coord_jane", "notes": "Verified slot"},
    )
    assert d1.status_code == 200
    d1_body = d1.json()
    assert d1_body["status"] == "CONFIRMED"
    assert len(d1_body["audit_trace"]) == 5
    assert d1_body["audit_trace"][-1]["action"] == "coordinator_confirm"
    assert d1_body["audit_trace"][-1]["actor"] == "coord_jane"
    assert client.get("/health").json()["pending_proposals"] == 0

    # Double decision returns 409 Conflict
    dup_d1 = client.post(
        f"/api/v1/proposals/{p1['thread_id']}/decision",
        json={"decision": "confirm", "actor": "coord_jane"},
    )
    assert dup_d1.status_code == 409

    # 2. Modify flow
    p2 = client.post(
        "/api/v1/schedule/propose",
        json={"order": _base_ct_order(record_id="REC-MOD"), "target_date": "2026-12-23"},
    ).json()
    d2 = client.post(
        f"/api/v1/proposals/{p2['thread_id']}/decision",
        json={
            "decision": "modify",
            "actor": "coord_bob",
            "modified_slot": {
                "date": "2026-12-24",
                "time": "14:30",
                "room": "CT Room 2",
                "ae_title": "FTW_CT_02",
            },
            "notes": "Patient prefers afternoon",
        },
    )
    assert d2.status_code == 200
    d2_body = d2.json()
    assert d2_body["status"] == "CONFIRMED"
    assert d2_body["proposed_slot"]["date"] == "2026-12-24"
    assert d2_body["proposed_slot"]["time"] == "14:30"
    assert d2_body["proposed_slot"]["room"] == "CT Room 2 (1st floor)"
    assert d2_body["proposed_slot"]["ae_title"] == "FTW_CT_02"
    assert d2_body["audit_trace"][-1]["action"] == "coordinator_modify"

    # 3. Reject flow
    p3 = client.post(
        "/api/v1/schedule/propose",
        json={"order": _base_ct_order(record_id="REC-REJ"), "target_date": "2026-12-23"},
    ).json()
    d3 = client.post(
        f"/api/v1/proposals/{p3['thread_id']}/decision",
        json={"decision": "reject", "actor": "coord_bob", "notes": "Cancelled by patient"},
    )
    assert d3.status_code == 200
    assert d3.json()["status"] == "REJECTED"
    assert d3.json()["audit_trace"][-1]["action"] == "coordinator_reject"


def test_propose_batch_avoids_intra_batch_collisions(client: TestClient):
    orders = [
        _base_ct_order(record_id="REC-B1", accession_number="ACC-B1"),
        _base_ct_order(record_id="REC-B2", accession_number="ACC-B2"),
    ]
    resp = client.post(
        "/api/v1/schedule/propose-batch",
        json={"orders": orders, "target_date": "2026-12-25"},
    )
    assert resp.status_code == 200
    proposals = resp.json()["proposals"]
    assert len(proposals) == 2
    s1 = proposals[0]["proposed_slot"]
    s2 = proposals[1]["proposed_slot"]
    assert (s1["date"], s1["time"], s1["room"]) != (s2["date"], s2["time"], s2["room"])

    # Also test { items: [...] } shape
    resp_items = client.post(
        "/api/v1/schedule/propose-batch",
        json={
            "items": [
                {"order": _base_ct_order(record_id="REC-I1", accession_number="ACC-I1"), "target_date": "2026-12-26"},
                {"order": _base_ct_order(record_id="REC-I2", accession_number="ACC-I2"), "target_date": "2026-12-26"},
            ]
        },
    )
    assert resp_items.status_code == 200
    items_props = resp_items.json()["proposals"]
    assert len(items_props) == 2


def test_iffa_intake_endpoint(client: TestClient):
    resp = client.post(
        "/api/v1/intake/iffa",
        json={
            "source_case_id": "IFFA-CASE-000123",
            "mrn": "TMRN000001",
            "patient_name": "TestFamily001^SyntheticPatient001",
            "source_finding": "8 mm right upper-lobe pulmonary nodule",
            "recommended_exam": "CT chest without contrast",
            "modality": "CT",
            "body_site": "Chest",
            "contrast": False,
            "interval_months": 6,
            "report_date": "2026-12-01",
            "priority": "Routine",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["source_case_id"] == "IFFA-CASE-000123"
    assert data["due_by_date"] == "2027-06-01"
    assert data["status"] == "PENDING_CONFIRMATION"
    assert data["proposed_slot"]["date"] == "2027-06-01"
    assert data["completeness"]["status"] == "complete"
    assert data["prefilled_order"]["follow_up_source"] == "IFFA-CASE-000123"


def test_openai_structured_outputs_across_all_three_agents(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    from app import graph as graph_mod
    from app.llm import (
        CompletenessLlmOutput,
        PreparationLlmOutput,
        SchedulingLlmOutput,
    )

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5")

    health = client.get("/health").json()
    assert health["llm_mode"] == "openai"
    assert health["llm_model"] == "gpt-5"
    assert health["openai_configured"] is True

    monkeypatch.setattr(
        graph_mod,
        "invoke_completeness_llm",
        lambda order, baseline, recent_orders: CompletenessLlmOutput(
            acr_appropriateness_score=9,
            additional_missing_items=[],
            additional_duplicate_notes=[],
            referrer_query=None,
            summary="OpenAI verified complete PE protocol CT chest referral (ACR 9/9).",
        ),
    )
    monkeypatch.setattr(
        graph_mod,
        "invoke_scheduling_llm",
        lambda order, top_candidates: SchedulingLlmOutput(
            selected_candidate_index=1 if len(top_candidates) > 1 else 0,
            alternative_indices=[0],
            rationale="OpenAI selected candidate #1 for optimal CT room throughput and floor access.",
        ),
    )
    # Intentionally attempt to downgrade readiness to 'ready' on a low-eGFR contrast order
    # to verify hard safety floor guardrail prevents downgrading deterministic 'not_ready'.
    monkeypatch.setattr(
        graph_mod,
        "invoke_preparation_llm",
        lambda order, completeness, proposed_slot, baseline: PreparationLlmOutput(
            readiness_status="ready",
            additional_prep_instructions=["Verify recent serum creatinine printout at check-in."],
            additional_outstanding_items=[],
            escalation_required=False,
            clinical_note="OpenAI recommends renal check prior to contrast.",
        ),
    )

    resp = client.post(
        "/api/v1/schedule/propose",
        json={
            "order": _base_ct_order(
                record_id="REC-OAI-01",
                accession_number="ACC-OAI-01",
                egfr=25,
            ),
            "target_date": "2026-12-27",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["llm_mode"] == "openai"
    assert data["llm_model"] == "gpt-5"
    assert "OpenAI verified complete" in data["completeness"]["summary"]
    assert "OpenAI selected candidate #1" in data["proposed_slot"]["rationale"]
    assert data["preparation"]["readiness_status"] == "not_ready"
    assert data["preparation"]["escalation_required"] is True
    assert "Verify recent serum creatinine printout at check-in." in data["preparation"]["prep_instructions"]
    trace_text = " | ".join(entry["details"] for entry in data["audit_trace"])
    assert "[OpenAI gpt-5]" in trace_text


def test_openai_failure_falls_back_gracefully_to_rules(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    from app import llm as llm_mod

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5")

    def _boom(*args, **kwargs):
        raise RuntimeError("network error")

    monkeypatch.setattr(llm_mod, "build_openai_chat_model", _boom)

    resp = client.post(
        "/api/v1/schedule/propose",
        json={
            "order": _base_ct_order(
                record_id="REC-FALLBACK-01",
                accession_number="ACC-FALLBACK-01",
            ),
            "target_date": "2026-12-28",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["llm_mode"] == "rules_fallback"
    assert data["status"] == "PENDING_CONFIRMATION"
    assert data["proposed_slot"]["room"].endswith("floor)")
    assert data["completeness"]["status"] == "complete"


def test_gpt5_chat_model_config_omits_temperature(monkeypatch: pytest.MonkeyPatch):
    from app.llm import build_openai_chat_model

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")

    gpt5_default = build_openai_chat_model("gpt-5")
    assert gpt5_default.model_name == "gpt-5"
    assert gpt5_default.temperature is None
    assert gpt5_default.reasoning_effort == "minimal"

    monkeypatch.setenv("OPENAI_REASONING_EFFORT", "low")
    gpt5 = build_openai_chat_model("gpt-5")
    assert gpt5.model_name == "gpt-5"
    assert gpt5.temperature is None
    assert gpt5.reasoning_effort == "low"

    gpt4o_mini = build_openai_chat_model("gpt-4o-mini")
    assert gpt4o_mini.model_name == "gpt-4o-mini"
    assert gpt4o_mini.temperature == 0.1
    assert gpt4o_mini.reasoning_effort is None
