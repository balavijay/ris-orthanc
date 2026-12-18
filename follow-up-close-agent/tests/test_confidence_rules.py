"""Unit tests for deterministic YAML IFU-CONFIDENCE-POC-001 rules and decision gates."""

from __future__ import annotations

import pytest

from app.confidence_rules import (
    DecisionGateError,
    evaluate_case_creation,
    is_measurement_within_tolerance,
    load_confidence_rules,
    score_confidence,
    validate_decision_gate,
)


def _complete_metadata(**overrides):
    meta = {
        "study_instance_uid": "2.25.1000",
        "series_instance_uid": "2.25.1000.1",
        "sop_instance_uid": "2.25.1000.1.1",
        "modality": "CT",
        "study_date": "2026-12-08",
        "facility_id": "DAL-01",
        "accession_number": "TACC2026000007",
        "study_description": "CT Chest without contrast",
        "body_part_examined": "CHEST",
    }
    meta.update(overrides)
    return meta


def _perfect_signals(**overrides):
    sig = {
        "raw_probability": 0.96,
        "metadata": _complete_metadata(),
        "report_available": True,
        "rule_applicability_status": "exact_supported_finding_and_complete_required_context",
        "identity_status": "patient_and_study_identity_verified",
        "model_version_status": "ACTIVE",
        "model_monitoring_status": "NORMAL",
    }
    sig.update(overrides)
    return sig


def test_yaml_exact_95_example():
    rules = load_confidence_rules()
    assert rules["ruleset"]["id"] == "IFU-CONFIDENCE-POC-001"
    assert rules["ruleset"]["version"] == "1.0.0"

    res = score_confidence(
        _perfect_signals(
            raw_probability=0.92,
            finding_agrees_but_measurement_diff_within_tolerance=True,
        ),
        component_overrides={"evidence_quality": 95, "image_quality": 90},
        model_version_id="gpt-5",
        evidence_ids=["RPT-2026-000007"],
        correlation_id="corr-example-95",
    )

    assert res["base_score"] == 95.0
    assert res["total_penalties"] == 0
    assert res["confidence_score"] == 95.0
    assert res["confidence_band"] == "HIGH"
    assert res["ui_color"] == "GREEN"
    assert res["recommended_action"] == "ADMIN_REVIEW"
    assert res["approval_enabled"] is True
    assert res["case_priority"] == "STANDARD_REVIEW"
    assert res["hard_stops_triggered"] == []

    expected_13_fields = {
        "confidence_score",
        "confidence_band",
        "component_scores",
        "penalties_applied",
        "hard_stops_triggered",
        "recommended_action",
        "approval_enabled",
        "model_version_id",
        "ruleset_id",
        "ruleset_version",
        "evidence_ids",
        "calculation_timestamp",
        "correlation_id",
    }
    assert expected_13_fields.issubset(res.keys())


def test_all_four_routing_bands():
    # HIGH: 90-100
    high = score_confidence(_perfect_signals(raw_probability=0.96))
    assert high["confidence_score"] == 100.0
    assert high["confidence_band"] == "HIGH"
    assert high["ui_color"] == "GREEN"
    assert high["recommended_action"] == "ADMIN_REVIEW"
    assert high["approval_enabled"] is True

    # MEDIUM: 75-89.99 (e.g. raw_probability=0.78 -> 80*0.30=24, no_key_image -> 70*0.20=14, rest 100*0.50=50 => 88.0)
    med = score_confidence(_perfect_signals(raw_probability=0.78, no_key_image=True))
    assert 75.0 <= med["confidence_score"] <= 89.99
    assert med["confidence_band"] == "MEDIUM"
    assert med["ui_color"] == "AMBER"
    assert med["recommended_action"] == "ADMIN_REVIEW_WITH_WARNING"
    assert med["approval_enabled"] is True

    # LOW: 50-74.99 (e.g. raw_probability=0.60 -> 40*0.3=12, no_key_image+no_localization -> 45*0.2=9, moderate_motion -> 75*0.15=11.25, report_silent -> 60*0.1=6 => 12+9+11.25+10+6+10+5 = 63.25)
    low = score_confidence(
        _perfect_signals(
            raw_probability=0.60,
            no_key_image=True,
            no_localization=True,
            moderate_motion_or_artifact=True,
            report_silent_on_finding=True,
        )
    )
    assert 50.0 <= low["confidence_score"] <= 74.99
    assert low["confidence_band"] == "LOW"
    assert low["ui_color"] == "ORANGE"
    assert low["recommended_action"] == "ESCALATE"
    assert low["approval_enabled"] is False

    # VERY_LOW: 0-49.99 (e.g. OOD -25 + multiple AI conflict -15 + prior contradiction -10 -> -50 from 90 = 40.0)
    vlow = score_confidence(
        _perfect_signals(
            raw_probability=0.60,  # base 82.0
            ood_flag=True,  # -25
            two_or_more_models_produce_materially_conflicting_findings=True,  # -15
        )
    )
    assert 0.0 <= vlow["confidence_score"] <= 49.99
    assert vlow["confidence_band"] == "VERY_LOW"
    assert vlow["ui_color"] == "RED"
    assert vlow["recommended_action"] == "ESCALATE"
    assert vlow["approval_enabled"] is False


def test_all_five_penalties_and_clamp():
    res = score_confidence(
        _perfect_signals(
            two_or_more_models_produce_materially_conflicting_findings=True,  # -15
            ood_flag=True,  # -25
            model_monitoring_status="WARNING",  # -10
            available_prior_materially_contradicts_current_ai_summary=True,  # -10
            report_explicitly_conflicts_with_ai=True,  # -20 (and sets image_report_agreement=20 -> base=92.0)
        )
    )
    penalty_ids = {p["id"] for p in res["penalties_applied"]}
    assert penalty_ids == {
        "MULTIPLE_AI_FINDINGS_CONFLICT",
        "OUT_OF_DISTRIBUTION",
        "MODEL_CALIBRATION_WARNING",
        "PRIOR_STUDY_CONTRADICTION",
        "REPORT_CONTRADICTION",
    }
    assert res["total_penalties"] == 80.0
    assert res["base_score"] == 92.0
    assert res["confidence_score"] == 12.0

    # Clamp floor at 0
    clamped = score_confidence(
        _perfect_signals(
            raw_probability=0.50,
            no_key_image=True,
            no_localization=True,
            measurement_expected_but_missing=True,
            two_or_more_models_produce_materially_conflicting_findings=True,
            ood_flag=True,
            model_monitoring_status="WARNING",
            available_prior_materially_contradicts_current_ai_summary=True,
            report_explicitly_conflicts_with_ai=True,
        )
    )
    assert clamped["confidence_score"] == 0.0


def test_all_five_hard_stops():
    # 1. PATIENT_IDENTITY_CONFLICT
    hs1 = score_confidence(_perfect_signals(identifier_mismatch_or_patient_conflict=True))
    assert hs1["hard_stops_triggered"][0]["id"] == "PATIENT_IDENTITY_CONFLICT"
    assert hs1["confidence_score"] <= 49.0
    assert hs1["approval_enabled"] is False
    assert hs1["recommended_action"] == "ESCALATE"

    # 2. SOURCE_EVIDENCE_MISSING
    hs2 = score_confidence(_perfect_signals(source_instance_unavailable=True))
    assert hs2["hard_stops_triggered"][0]["id"] == "SOURCE_EVIDENCE_MISSING"
    assert hs2["confidence_score"] <= 49.0
    assert hs2["approval_enabled"] is False
    assert hs2["recommended_action"] == "ESCALATE"

    # 3. UNSUPPORTED_FINDING
    hs3 = score_confidence(_perfect_signals(unsupported_finding_type=True))
    assert hs3["hard_stops_triggered"][0]["id"] == "UNSUPPORTED_FINDING"
    assert hs3["confidence_score"] <= 49.0
    assert hs3["approval_enabled"] is False
    assert hs3["recommended_action"] == "ESCALATE"

    # 4. CRITICAL_IMAGE_QUALITY_FAILURE (image_quality < 40: severe motion -50 + incomplete coverage -35 = 15)
    hs4 = score_confidence(
        _perfect_signals(severe_motion_or_artifact=True, incomplete_anatomic_coverage=True)
    )
    assert hs4["component_scores"]["image_quality"] == 15.0
    assert hs4["hard_stops_triggered"][0]["id"] == "CRITICAL_IMAGE_QUALITY_FAILURE"
    assert hs4["confidence_score"] <= 49.0
    assert hs4["approval_enabled"] is False
    assert hs4["recommended_action"] == "ESCALATE"

    # 5. INVALID_MODEL_VERSION -> force_score_max 0 & PROCESSING_FAILED
    hs5 = score_confidence(_perfect_signals(model_version_status="RETIRED"))
    assert hs5["hard_stops_triggered"][0]["id"] == "INVALID_MODEL_VERSION"
    assert hs5["confidence_score"] == 0.0
    assert hs5["approval_enabled"] is False
    assert hs5["recommended_action"] == "PROCESSING_FAILED"


def test_metadata_completeness_and_measurement_tolerance():
    # 1 required missing (70) + 1 optional missing (-10) = 60
    md1 = score_confidence(
        _perfect_signals(
            metadata=_complete_metadata(sop_instance_uid="", accession_number="")
        )
    )
    assert md1["component_scores"]["metadata_completeness"] == 60.0

    # 2 required missing (40)
    md2 = score_confidence(
        _perfect_signals(
            metadata=_complete_metadata(sop_instance_uid="", series_instance_uid="")
        )
    )
    assert md2["component_scores"]["metadata_completeness"] == 40.0

    # 3+ required missing (0)
    md3 = score_confidence(
        _perfect_signals(
            metadata=_complete_metadata(
                sop_instance_uid="", series_instance_uid="", facility_id=""
            )
        )
    )
    assert md3["component_scores"]["metadata_completeness"] == 0.0

    # Measurement tolerance: <= 2 mm OR <= 20%
    assert is_measurement_within_tolerance(6.0, 8.0) is True   # 2 mm absolute
    assert is_measurement_within_tolerance(20.0, 24.0) is True # 16.7% relative (> 2 mm)
    assert is_measurement_within_tolerance(20.0, 30.0) is False # 10 mm and 33%

    # Within tolerance -> score 90, no REPORT_CONTRADICTION penalty
    tol_ok = score_confidence(_perfect_signals(ai_size_mm=6.0, report_size_mm=7.5))
    assert tol_ok["component_scores"]["image_report_agreement"] == 90.0
    assert tol_ok["penalties_applied"] == []

    # Outside tolerance -> score 20 AND REPORT_CONTRADICTION penalty (-20)
    tol_bad = score_confidence(_perfect_signals(ai_size_mm=6.0, report_size_mm=15.0))
    assert tol_bad["component_scores"]["image_report_agreement"] == 20.0
    assert any(p["id"] == "REPORT_CONTRADICTION" for p in tol_bad["penalties_applied"])


def test_case_creation_and_decision_gates():
    assert evaluate_case_creation(False, False) == "DO_NOT_CREATE_CASE"
    assert evaluate_case_creation(False, True) == "DO_NOT_CREATE_CASE"
    assert evaluate_case_creation(True, True) == "LINK_TO_EXISTING_CASE"
    assert evaluate_case_creation(True, False) == "CREATE_CASE"

    # Row version mismatch -> 409
    with pytest.raises(DecisionGateError) as err409:
        validate_decision_gate(
            action="approve",
            approval_enabled=True,
            hard_stops_triggered=[],
            evidence_reviewed=True,
            expected_row_version=1,
            current_row_version=2,
            actor="admin",
            decision_reason="Confirmed",
        )
    assert err409.value.status_code == 409

    # Blocked approval -> 403
    with pytest.raises(DecisionGateError) as err403:
        validate_decision_gate(
            action="approve",
            approval_enabled=False,
            hard_stops_triggered=[],
            evidence_reviewed=True,
            expected_row_version=1,
            current_row_version=1,
            actor="admin",
            decision_reason="Confirmed",
        )
    assert err403.value.status_code == 403

    # Missing evidence_reviewed -> 422
    with pytest.raises(DecisionGateError) as err422:
        validate_decision_gate(
            action="approve",
            approval_enabled=True,
            hard_stops_triggered=[],
            evidence_reviewed=False,
            expected_row_version=1,
            current_row_version=1,
            actor="admin",
            decision_reason="Confirmed",
        )
    assert err422.value.status_code == 422

    # clinical_resolve requires RADIOLOGIST or DOCTOR -> 403 for ADMIN
    with pytest.raises(DecisionGateError) as err_rbac:
        validate_decision_gate(
            action="clinical_resolve",
            approval_enabled=False,
            hard_stops_triggered=[{"id": "SOURCE_EVIDENCE_MISSING"}],
            evidence_reviewed=True,
            actor="admin",
            actor_role="ADMIN",
            clinical_resolution_note="Reconciled",
        )
    assert err_rbac.value.status_code == 403

    # clinical_resolve succeeds for RADIOLOGIST
    ok = validate_decision_gate(
        action="clinical_resolve",
        approval_enabled=False,
        hard_stops_triggered=[{"id": "SOURCE_EVIDENCE_MISSING"}],
        evidence_reviewed=True,
        actor="elena",
        actor_role="RADIOLOGIST",
        clinical_resolution_note="Reviewed PACS study directly; approved 6-month CT.",
    )
    assert ok["valid"] is True
    assert ok["action"] == "clinical_resolve"
