"""Orthanc Active PACS Python plugin hooks and RIS integration REST endpoints."""

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

import orthanc

WORKLIST_DIR = os.environ.get("ORTHANC_WORKLIST_DIR", "/var/lib/orthanc/worklists")
PACS_TIER = os.environ.get("PACS_TIER", "ACTIVE")
RIS_WEBHOOK_URL = os.environ.get(
    "RIS_WEBHOOK_URL", "http://host.docker.internal:3000/api/pacs/webhook"
)
PUBLIC_BASE_URL = os.environ.get("PACS_PUBLIC_BASE_URL", "http://localhost:8042").rstrip("/")


def _sanitize_filename(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]", "_", (value or "").strip())
    return cleaned or "UNKNOWN"


def _normalize_dicom_date(value: str) -> str:
    digits = re.sub(r"[^0-9]", "", value or "")
    return digits[:8] if len(digits) >= 8 else ""


def _normalize_dicom_time(value: str) -> str:
    if not value:
        return ""
    if "T" in value:
        value = value.split("T", 1)[1]
    digits = re.sub(r"[^0-9]", "", value)
    if len(digits) >= 6:
        return digits[:6]
    if len(digits) == 4:
        return digits + "00"
    return digits


def _json_response(output, status_code: int, payload: dict) -> None:
    body = json.dumps(payload).encode("utf-8")
    if status_code == 200:
        output.AnswerBuffer(body, "application/json")
    else:
        output.SendHttpStatus(status_code, body, len(body))


def _study_details(study_id: str) -> dict:
    study_info = json.loads(orthanc.RestApiGet(f"/studies/{study_id}"))
    main_tags = study_info.get("MainDicomTags", {})
    patient_tags = study_info.get("PatientMainDicomTags", {})

    instances = json.loads(orthanc.RestApiGet(f"/studies/{study_id}/instances"))
    series_list = json.loads(orthanc.RestApiGet(f"/studies/{study_id}/series"))

    modalities = []
    for series in series_list:
        mod = series.get("MainDicomTags", {}).get("Modality")
        if mod and mod not in modalities:
            modalities.append(mod)

    return {
        "orthancStudyId": study_id,
        "accessionNumber": main_tags.get("AccessionNumber", ""),
        "studyInstanceUID": main_tags.get("StudyInstanceUID", ""),
        "patientId": patient_tags.get("PatientID", ""),
        "modality": ",".join(modalities) if modalities else main_tags.get("ModalitiesInStudy", ""),
        "instanceCount": len(instances),
    }


def OnStoredInstance(dicom, instanceId):
    """Log key DICOM identifiers whenever an instance is stored in Orthanc."""
    try:
        tags = json.loads(dicom.GetInstanceSimplifiedJson())
        patient_id = tags.get("PatientID", "")
        accession = tags.get("AccessionNumber", "")
        modality = tags.get("Modality", "")
        study_uid = tags.get("StudyInstanceUID", "")
        orthanc.LogInfo(
            f"[{PACS_TIER}] Stored instance {instanceId}: "
            f"PatientID={patient_id} AccessionNumber={accession} "
            f"Modality={modality} StudyInstanceUID={study_uid}"
        )
    except Exception as exc:
        orthanc.LogWarning(f"[{PACS_TIER}] OnStoredInstance logging error: {exc}")


def OnStableStudy(studyId, tags, metadata):
    """Notify RIS webhook when a study stabilizes; never crash Orthanc if RIS is offline."""
    try:
        details = _study_details(studyId)
    except Exception:
        tags = tags or {}
        details = {
            "orthancStudyId": studyId,
            "accessionNumber": tags.get("AccessionNumber", ""),
            "studyInstanceUID": tags.get("StudyInstanceUID", ""),
            "patientId": tags.get("PatientID", ""),
            "modality": tags.get("Modality", ""),
            "instanceCount": 0,
        }

    payload = {
        "event": "STABLE_STUDY",
        "tier": PACS_TIER,
        "orthancStudyId": details["orthancStudyId"],
        "accessionNumber": details["accessionNumber"],
        "studyInstanceUID": details["studyInstanceUID"],
        "patientId": details["patientId"],
        "modality": details["modality"],
        "instanceCount": details["instanceCount"],
    }

    try:
        req = urllib.request.Request(
            RIS_WEBHOOK_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as resp:
            orthanc.LogInfo(
                f"[{PACS_TIER}] RIS webhook delivered for {details['accessionNumber']}: "
                f"HTTP {resp.status}"
            )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        orthanc.LogWarning(
            f"[{PACS_TIER}] RIS webhook unavailable ({RIS_WEBHOOK_URL}): {exc}"
        )
    except Exception as exc:
        orthanc.LogWarning(f"[{PACS_TIER}] RIS webhook error: {exc}")


def _on_change(changeType, resourceType, resourceId):
    if changeType == orthanc.ChangeType.STABLE_STUDY:
        tags = {}
        metadata = {}
        try:
            study_info = json.loads(orthanc.RestApiGet(f"/studies/{resourceId}"))
            tags = {
                **study_info.get("PatientMainDicomTags", {}),
                **study_info.get("MainDicomTags", {}),
            }
            metadata = json.loads(orthanc.RestApiGet(f"/studies/{resourceId}/metadata"))
        except Exception:
            pass
        OnStableStudy(resourceId, tags, metadata)


def handle_study_status(output, uri, **request):
    """GET /ris-sync/study-status/(.*) - Look up study availability and viewer URLs."""
    if request.get("method") != "GET":
        output.SendMethodNotAllowed("GET")
        return

    groups = request.get("groups") or []
    accession = urllib.parse.unquote(groups[0]) if groups else ""
    if not accession:
        _json_response(output, 400, {"error": "Accession number is required"})
        return

    try:
        find_payload = {
            "Level": "Study",
            "Query": {"AccessionNumber": accession},
            "Expand": True,
        }
        matches = json.loads(
            orthanc.RestApiPost("/tools/find", json.dumps(find_payload))
        )
        if not matches:
            _json_response(
                output,
                200,
                {
                    "available": False,
                    "tier": PACS_TIER,
                    "accession": accession,
                    "orthancStudyId": None,
                    "studyInstanceUID": None,
                    "modality": None,
                    "instanceCount": 0,
                    "stoneViewerUrl": None,
                    "ohifViewerUrl": None,
                    "explorerUrl": None,
                },
            )
            return

        study_id = matches[0]["ID"]
        details = _study_details(study_id)
        study_uid = details["studyInstanceUID"]

        _json_response(
            output,
            200,
            {
                "available": True,
                "tier": PACS_TIER,
                "accession": accession,
                "orthancStudyId": study_id,
                "studyInstanceUID": study_uid,
                "modality": details["modality"],
                "instanceCount": details["instanceCount"],
                "stoneViewerUrl": (
                    f"{PUBLIC_BASE_URL}/stone-webviewer/index.html?study={study_uid}"
                ),
                "ohifViewerUrl": (
                    f"{PUBLIC_BASE_URL}/ohif/viewer?StudyInstanceUIDs={study_uid}"
                ),
                "explorerUrl": f"{PUBLIC_BASE_URL}/ui/app/#/studies/{study_id}",
            },
        )
    except Exception as exc:
        _json_response(output, 500, {"error": str(exc)})


def handle_create_worklist(output, uri, **request):
    """POST /ris-sync/worklist - Create a DICOM MWL .wl file via Orthanc /tools/create-dicom."""
    if request.get("method") != "POST":
        output.SendMethodNotAllowed("POST")
        return

    try:
        body_raw = request.get("body", b"")
        if isinstance(body_raw, bytes):
            body_raw = body_raw.decode("utf-8")
        data = json.loads(body_raw or "{}")

        accession = (data.get("accessionNumber") or "").strip()
        if not accession:
            _json_response(output, 400, {"error": "accessionNumber is required"})
            return

        sps_item = {
            "Modality": data.get("modality", "OT"),
            "ScheduledStationAETitle": data.get("scheduledStationAet", ""),
            "ScheduledProcedureStepStartDate": _normalize_dicom_date(
                data.get("scheduledStartDate", "")
            ),
            "ScheduledProcedureStepStartTime": _normalize_dicom_time(
                data.get("scheduledStartTime", "")
            ),
            "ScheduledProcedureStepDescription": data.get("procedureDescription", ""),
            "ScheduledProcedureStepID": data.get("scheduledProcedureStepId", ""),
        }

        tags = {
            "SpecificCharacterSet": "ISO_IR 100",
            "AccessionNumber": accession,
            "PatientID": data.get("patientId", ""),
            "PatientName": data.get("patientName", ""),
            "PatientBirthDate": _normalize_dicom_date(data.get("patientBirthDate", "")),
            "PatientSex": (data.get("patientSex", "") or "")[:1].upper(),
            "RequestedProcedureID": data.get("requestedProcedureId", ""),
            "RequestedProcedureDescription": data.get("procedureDescription", ""),
            "ScheduledProcedureStepSequence": [sps_item],
        }
        study_uid = (data.get("studyInstanceUID") or "").strip()
        if study_uid:
            tags["StudyInstanceUID"] = study_uid

        created = json.loads(
            orthanc.RestApiPost(
                "/tools/create-dicom",
                json.dumps({"Tags": tags, "Force": True}),
            )
        )
        instance_id = created["ID"]
        try:
            dicom_bytes = orthanc.RestApiGet(f"/instances/{instance_id}/file")
        finally:
            try:
                orthanc.RestApiDelete(f"/instances/{instance_id}")
            except Exception:
                pass

        os.makedirs(WORKLIST_DIR, exist_ok=True)
        safe_accession = _sanitize_filename(accession)
        wl_path = os.path.join(WORKLIST_DIR, f"{safe_accession}.wl")
        with open(wl_path, "wb") as fh:
            fh.write(dicom_bytes)

        orthanc.LogInfo(f"[{PACS_TIER}] Created MWL worklist file {wl_path}")
        _json_response(output, 200, {"ok": True, "path": wl_path})
    except Exception as exc:
        _json_response(output, 500, {"error": str(exc)})


def handle_delete_worklist(output, uri, **request):
    """DELETE /ris-sync/worklist/(.*) - Remove an existing MWL .wl file if present."""
    if request.get("method") != "DELETE":
        output.SendMethodNotAllowed("DELETE")
        return

    groups = request.get("groups") or []
    accession = urllib.parse.unquote(groups[0]) if groups else ""
    if not accession:
        _json_response(output, 400, {"error": "Accession number is required"})
        return

    safe_accession = _sanitize_filename(accession)
    wl_path = os.path.join(WORKLIST_DIR, f"{safe_accession}.wl")
    deleted = False
    if os.path.exists(wl_path):
        os.remove(wl_path)
        deleted = True
        orthanc.LogInfo(f"[{PACS_TIER}] Deleted MWL worklist file {wl_path}")

    _json_response(output, 200, {"ok": True, "deleted": deleted, "path": wl_path})


orthanc.RegisterOnStoredInstanceCallback(OnStoredInstance)
orthanc.RegisterOnChangeCallback(_on_change)
orthanc.RegisterRestCallback("/ris-sync/study-status/(.*)", handle_study_status)
orthanc.RegisterRestCallback("/ris-sync/worklist/(.*)", handle_delete_worklist)
orthanc.RegisterRestCallback("/ris-sync/worklist", handle_create_worklist)
