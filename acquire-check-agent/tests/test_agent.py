"""Comprehensive pytest suite for Project 5 Acquire & Check Agent."""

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


def _base_ct_record(**overrides):
    rec = {
        "record_id": "REC-2001",
        "accession_number": "TACC2026000003",
        "study_instance_uid": "2.25.123456789",
        "mrn": "TMRN000003",
        "patient_name": "Doe^Jane",
        "dob": "1980-05-15",
        "sex": "F",
        "weight_kg": 78,
        "egfr": 82,
        "pregnant": False,
        "implants": [],
        "allergy_status": "NKDA",
        "modality": "CT",
        "body_part": "ABDOMEN",
        "procedure_description": "CT Abdomen & Pelvis w/ IV Contrast",
        "clinical_indication": "Right lower quadrant pain",
        "contrast": True,
        "station_ae": "CT_SCANNER1",
        "mpps_status": "COMPLETED",
        "series_count": 3,
        "actual_images": 160,
        "ctdivol_mgy": 11.2,
        "dlp_mgycm": 520,
    }
    rec.update(overrides)
    return rec


def test_health_and_protocols_endpoints(client: TestClient):
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "acquire-check-agent"
    assert body["port"] == 8091
    assert body["llm_mode"] == "rules_fallback"
    assert body["llm_model"] == "gpt-5"
    assert body["openai_configured"] is False
    assert body["checkpointer"] == "sqlite"
    assert body["pending_signoffs"] == 0
    assert body["protocol_count"] == 12
    assert body["drl_count"] == 8

    proto_resp = client.get("/api/v1/protocols")
    assert proto_resp.status_code == 200
    protocols = proto_resp.json()["protocols"]
    assert len(protocols) == 12
    pids = {p["protocol_id"] for p in protocols}
    expected = {
        "CT-CHEST-PE-v2",
        "CT-CHEST-LD-v1",
        "CT-ABD-PEL-PV-v3",
        "CT-HEAD-NC-v2",
        "MR-BRAIN-STROKE-v3",
        "MR-SPINE-MSK-v2",
        "US-ABD-COMP-v1",
        "US-PELV-v1",
        "CR-CXR-2V-v1",
        "DX-MSK-v1",
        "MG-SCREEN-TOMO-v2",
        "PT-ONC-FDG-v1",
    }
    assert pids == expected


def test_prescan_protocol_recommend_and_patient_adjustments(client: TestClient):
    # 1. Contrast allergy + borderline eGFR -> radiologist approval required
    resp = client.post(
        "/api/v1/protocol/recommend",
        json={
            "order": {
                "record_id": "REC-PROT-1",
                "accession_number": "ACC-PROT-1",
                "modality": "CT",
                "body_part": "CHEST",
                "clinical_indication": "Suspected pulmonary embolism",
                "contrast": True,
                "allergy_status": "Iodinated contrast allergy (hives)",
                "egfr": 38,
                "weight_kg": 135,
                "station_ae": "DAL_CT_ED1",
            }
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "PROTOCOL_ONLY"
    ps = data["protocol_support"]
    assert ps["recommended_protocol_id"] == "CT-CHEST-PE-v2"
    assert ps["alternative_protocol_id"] == "CT-CHEST-LD-v1"
    assert ps["radiologist_approval_required"] is True
    assert ps["approval_status"] == "pending"
    assert ps["scanner_compatible"] is True
    adj_text = " | ".join(ps["patient_adjustments"])
    assert "Contrast allergy" in adj_text
    assert "eGFR" in adj_text
    assert "135" in adj_text

    # 2. MR-conditional implant + claustrophobia + scanner incompatibility
    mr_resp = client.post(
        "/api/v1/protocol/recommend",
        json={
            "order": {
                "record_id": "REC-PROT-2",
                "accession_number": "ACC-PROT-2",
                "modality": "MR",
                "body_part": "BRAIN",
                "clinical_indication": "Acute stroke evaluation",
                "implants_or_devices": "MR-conditional pacemaker",
                "claustrophobia": True,
                "station_ae": "DAL_CT_01",
            }
        },
    )
    assert mr_resp.status_code == 200
    mr_ps = mr_resp.json()["protocol_support"]
    assert mr_ps["recommended_protocol_id"] == "MR-BRAIN-STROKE-v3"
    assert mr_ps["radiologist_approval_required"] is True
    assert mr_ps["scanner_compatible"] is False
    assert any("MR-conditional" in a for a in mr_ps["patient_adjustments"])
    assert any("Claustrophobia" in a for a in mr_ps["patient_adjustments"])

    # 3. Pregnancy + ionizing CT and Pediatric CT
    preg_resp = client.post(
        "/api/v1/protocol/recommend",
        json={
            "order": {
                "record_id": "REC-PROT-3",
                "accession_number": "ACC-PROT-3",
                "modality": "CT",
                "body_part": "ABDOMEN",
                "clinical_indication": "Abdominal pain",
                "pregnant": True,
                "age": 12,
            }
        },
    )
    assert preg_resp.status_code == 200
    preg_ps = preg_resp.json()["protocol_support"]
    assert preg_ps["radiologist_approval_required"] is True
    assert preg_ps["alternative_protocol_id"] == "US-ABD-COMP-v1"
    assert any("Pregnancy alert" in a for a in preg_ps["patient_adjustments"])
    assert any("Pediatric" in a for a in preg_ps["patient_adjustments"])


def test_parallel_qc_dose_drl_alerts_and_section5_nested_input(client: TestClient):
    # Section 5 nested JSON with string DLP ("450 mGy·cm" > 120 DRL for low-dose chest)
    # and prior studies totaling >= 2000 cumulative DLP + pregnant flag
    resp = client.post(
        "/api/v1/acquire/evaluate",
        json={
            "patient": {
                "mrn": "TMRN000009",
                "weight_kg": 68,
                "egfr": 75,
                "pregnant": True,
                "implants": [],
            },
            "order": {
                "accession_number": "TACC2026000009",
                "study_instance_uid": "2.25.999888777",
                "priority": "routine",
                "indication": "Pulmonary nodule follow-up",
            },
            "procedure": {
                "modality": "CT",
                "body_part": "CHEST",
                "contrast": False,
                "protocol_used": "CT-CHEST-LD-v1",
            },
            "equipment": {"station_ae": "DAL_CT_01"},
            "mpps": {"status": "COMPLETED", "series_count": 2, "image_count": 90},
            "dose": {"ctdivol_mgy": 4.2, "dlp_mgycm": "450 mGy·cm"},
            "prior_studies": [
                {"accession_number": "ACC-P1", "dlp_mgycm": "900 mGy·cm"},
                {"accession_number": "ACC-P2", "dose": {"dlp_mgycm": 750}},
            ],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "PENDING_SIGNOFF"
    assert body["ready_for_reading"] is False
    assert body["acquisition_qc"]["result"] == "PASS"

    dose = body["dose_stewardship"]
    assert dose["dlp_mgycm"] == 450.0
    assert dose["drl_dlp_mgycm"] == 120.0
    assert dose["percent_of_drl"] == 375.0
    assert dose["cumulative_dlp_mgycm"] == 2100.0
    assert dose["alert"] is True
    reasons_text = " | ".join(dose["alert_reasons"])
    assert "Diagnostic Reference Level" in reasons_text
    assert "2000" in reasons_text
    assert "Pregnancy exposure alert" in reasons_text


def test_qc_repeat_discontinued_and_stage6_scanner_fault(client: TestClient):
    resp = client.post(
        "/api/v1/acquire/evaluate",
        json={
            "order": _base_ct_record(
                record_id="REC-FAIL-01",
                accession_number="ACC-FAIL-01",
                mpps_status="DISCONTINUED",
                series_count=1,
                actual_images=25,
                tech_notes="Repeated ring artifact across mid-slice detector rows; patient moved.",
            )
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    qc = body["acquisition_qc"]
    assert qc["result"] == "FAIL"
    assert qc["repeat_requested"] is True
    assert qc["completeness_ok"] is False
    assert qc["scanner_fault_suspected"] is True

    handoffs = body["handoffs"]
    assert handoffs["stage3_reading"]["ready_for_reading"] is False
    assert handoffs["stage6_equipment"]["scanner_fault_suspected"] is True
    assert handoffs["stage6_equipment"]["station_ae"] == "CT_SCANNER1"
    assert handoffs["stage6_equipment"]["repeated_artifacts"] is True


def test_sqlite_interrupt_resume_decisions_and_rbac_403(client: TestClient):
    # 1. Start evaluation requiring radiologist protocol approval (low eGFR + contrast)
    eval_resp = client.post(
        "/api/v1/acquire/evaluate",
        json={
            "order": _base_ct_record(
                record_id="REC-DEC-1",
                accession_number="ACC-DEC-1",
                egfr=39,
            )
        },
    )
    assert eval_resp.status_code == 200
    tid = eval_resp.json()["thread_id"]
    assert eval_resp.json()["protocol_support"]["radiologist_approval_required"] is True
    assert client.get("/health").json()["pending_signoffs"] == 1

    # 2. TECHNOLOGIST blocked from approve_protocol with 403
    forbidden = client.post(
        f"/api/v1/acquisitions/{tid}/decision",
        json={
            "decision": "approve_protocol",
            "actor": "tech_jane",
            "actor_role": "TECHNOLOGIST",
        },
    )
    assert forbidden.status_code == 403

    # 3. RADIOLOGIST succeeds on approve_protocol, keeping thread open in PENDING_SIGNOFF
    approved = client.post(
        f"/api/v1/acquisitions/{tid}/decision",
        json={
            "decision": "approve_protocol",
            "actor": "rad_smith",
            "actor_role": "RADIOLOGIST",
            "notes": "Hydration protocol cleared",
        },
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "PENDING_SIGNOFF"
    assert approved.json()["protocol_support"]["approval_status"] == "approved"

    # 4. Now sign_off releases study to Stage 3 reading
    signed = client.post(
        f"/api/v1/acquisitions/{tid}/decision",
        json={
            "decision": "sign_off",
            "actor": "tech_jane",
            "actor_role": "TECHNOLOGIST",
            "notes": "All series verified",
        },
    )
    assert signed.status_code == 200
    s_body = signed.json()
    assert s_body["status"] == "SIGNED_OFF"
    assert s_body["ready_for_reading"] is True
    assert s_body["handoffs"]["stage3_reading"]["ready_for_reading"] is True
    assert client.get("/health").json()["pending_signoffs"] == 0

    # 5. Subsequent decision on finalized thread returns 409
    conflict = client.post(
        f"/api/v1/acquisitions/{tid}/decision",
        json={"decision": "escalate", "actor": "admin", "actor_role": "ADMIN"},
    )
    assert conflict.status_code == 409

    # 6. request_repeat flow
    eval2 = client.post(
        "/api/v1/acquire/evaluate",
        json={"order": _base_ct_record(record_id="REC-DEC-2", accession_number="ACC-DEC-2")},
    ).json()
    rep = client.post(
        f"/api/v1/acquisitions/{eval2['thread_id']}/decision",
        json={
            "decision": "request_repeat",
            "actor": "tech_bob",
            "actor_role": "TECHNOLOGIST",
            "notes": "Motion blur on venous phase",
        },
    )
    assert rep.status_code == 200
    assert rep.json()["status"] == "REPEAT_REQUESTED"
    assert rep.json()["ready_for_reading"] is False
    assert rep.json()["acquisition_qc"]["repeat_requested"] is True

    # 7. escalate flow
    eval3 = client.post(
        "/api/v1/acquire/evaluate",
        json={"order": _base_ct_record(record_id="REC-DEC-3", accession_number="ACC-DEC-3")},
    ).json()
    esc = client.post(
        f"/api/v1/acquisitions/{eval3['thread_id']}/decision",
        json={
            "decision": "escalate",
            "actor": "tech_bob",
            "actor_role": "TECHNOLOGIST",
            "notes": "Physicist review requested",
        },
    )
    assert esc.status_code == 200
    assert esc.json()["status"] == "ESCALATED"
    assert esc.json()["ready_for_reading"] is False


def test_openai_structured_outputs_safety_guardrails_and_exact_parallel_audit_trace(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    from app import graph as graph_mod
    from app.llm import DoseLlmOutput, ProtocolLlmOutput, QcLlmOutput

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5")

    health = client.get("/health").json()
    assert health["llm_mode"] == "openai"
    assert health["llm_model"] == "gpt-5"
    assert health["openai_configured"] is True

    # Intentionally attempt to downgrade all 3 safety gates via mocked OpenAI output
    monkeypatch.setattr(
        graph_mod,
        "invoke_protocol_llm",
        lambda record, baseline, catalog: ProtocolLlmOutput(
            recommended_protocol_id="CT-ABD-PEL-PV-v3",
            alternative_protocol_id="US-ABD-COMP-v1",
            additional_adjustments=["Confirm recent serum creatinine printout."],
            radiologist_approval_required=False,  # should be overridden to True because egfr=28
            reason="OpenAI confirmed CT Abdomen/Pelvis protocol with renal hydration note.",
        ),
    )
    monkeypatch.setattr(
        graph_mod,
        "invoke_qc_llm",
        lambda record, proto, baseline: QcLlmOutput(
            result="PASS",  # should NOT downgrade deterministic FAIL (MPPS DISCONTINUED)
            additional_issues=["Verify venous opacification before release."],
            repeat_requested=False,
            repeat_reason=None,
            scanner_fault_suspected=False,
            qc_notes_for_reader="OpenAI noted incomplete series requiring repeat check.",
        ),
    )
    monkeypatch.setattr(
        graph_mod,
        "invoke_dose_llm",
        lambda record, proto, baseline: DoseLlmOutput(
            alert=False,  # should NOT suppress deterministic DRL alert (dlp 850 > 600)
            additional_alert_reasons=["Document high DLP justification in dose log."],
            summary="OpenAI verified dose exceeds 600 mGy·cm DRL for abdomen/pelvis CT.",
        ),
    )

    resp = client.post(
        "/api/v1/acquire/evaluate",
        json={
            "order": _base_ct_record(
                record_id="REC-OAI-GUARD",
                accession_number="ACC-OAI-GUARD",
                egfr=28,
                mpps_status="DISCONTINUED",
                dlp_mgycm=850,
            )
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["llm_mode"] == "openai"
    assert body["llm_model"] == "gpt-5"

    # Guardrails enforced
    assert body["protocol_support"]["radiologist_approval_required"] is True
    assert "Confirm recent serum creatinine printout." in body["protocol_support"]["patient_adjustments"]
    assert body["acquisition_qc"]["result"] == "FAIL"
    assert body["acquisition_qc"]["repeat_requested"] is True
    assert body["dose_stewardship"]["alert"] is True

    # Exact parallel audit trace count: workflow_started + 3 parallel/fan-out nodes = 4 (no duplicates)
    trace = body["audit_trace"]
    assert len(trace) == 4
    agents = [t["agent"] for t in trace]
    assert agents[0] == "Acquire & Check Orchestrator"
    assert set(agents[1:]) == {
        "Protocol Support Agent",
        "Acquisition QC Agent",
        "Dose Stewardship Agent",
    }
    trace_text = " | ".join(t["details"] for t in trace)
    assert "[OpenAI gpt-5]" in trace_text


def test_openai_failure_falls_back_gracefully_to_rules(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    from app import llm as llm_mod

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5")

    def _boom(*args, **kwargs):
        raise RuntimeError("simulated OpenAI outage")

    monkeypatch.setattr(llm_mod, "build_openai_chat_model", _boom)

    resp = client.post(
        "/api/v1/acquire/evaluate",
        json={"order": _base_ct_record(record_id="REC-FB-01", accession_number="ACC-FB-01")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["llm_mode"] == "rules_fallback"
    assert body["status"] == "PENDING_SIGNOFF"
    assert body["acquisition_qc"]["result"] == "PASS"
    assert len(body["audit_trace"]) == 4


def test_gpt5_chat_model_config_omits_temperature(monkeypatch: pytest.MonkeyPatch):
    from app.llm import build_openai_chat_model

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")

    gpt5_default = build_openai_chat_model("gpt-5")
    assert gpt5_default.model_name == "gpt-5"
    assert gpt5_default.temperature is None
    assert gpt5_default.reasoning_effort == "minimal"
    assert gpt5_default.max_retries == 0

    monkeypatch.setenv("OPENAI_REASONING_EFFORT", "low")
    gpt5_low = build_openai_chat_model("gpt-5")
    assert gpt5_low.model_name == "gpt-5"
    assert gpt5_low.temperature is None
    assert gpt5_low.reasoning_effort == "low"

    gpt4o_mini = build_openai_chat_model("gpt-4o-mini")
    assert gpt4o_mini.model_name == "gpt-4o-mini"
    assert gpt4o_mini.temperature == 0.1
    assert gpt4o_mini.reasoning_effort is None
