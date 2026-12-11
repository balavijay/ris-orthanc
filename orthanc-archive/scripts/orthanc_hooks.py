"""Orthanc Python plugin hooks for Orthanc Archive PACS.

Provides:
- OnStoredInstance(dicom, instanceId): Logs PatientID, AccessionNumber, Modality, StudyInstanceUID.
- OnStableStudy(studyId, tags, metadata): Sends non-blocking STABLE_STUDY webhook to RIS.
- GET /ris-sync/study-status/(.*): Queries Orthanc study index by AccessionNumber and returns
  availability, metadata, and Stone/OHIF/Explorer 2 viewer URLs.
"""

import json
import os
import urllib.error
import urllib.request

try:
    import orthanc
except ImportError:  # Allows syntax checks / unit imports outside Orthanc container
    orthanc = None


RIS_WEBHOOK_URL = os.environ.get(
    "RIS_WEBHOOK_URL", "http://host.docker.internal:3000/api/pacs/webhook"
)
PACS_TIER = os.environ.get("PACS_TIER", "ARCHIVE")
PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "http://localhost:8043").rstrip("/")


def _log(message: str) -> None:
    if orthanc is not None:
        orthanc.LogWarning(f"[{PACS_TIER}] {message}")


def _extract_study_summary(study_id: str, study_obj: dict | None = None) -> dict:
    """Fetch modality and instance count for an Orthanc study UUID."""
    if study_obj is None and orthanc is not None:
        study_obj = json.loads(orthanc.RestApiGet(f"/studies/{study_id}"))
    study_obj = study_obj or {}

    main_tags = study_obj.get("MainDicomTags", {})
    patient_tags = study_obj.get("PatientMainDicomTags", {})

    modality = ""
    instance_count = 0

    if orthanc is not None:
        try:
            series_list = json.loads(orthanc.RestApiGet(f"/studies/{study_id}/series"))
            modalities = []
            for series in series_list:
                s_mod = series.get("MainDicomTags", {}).get("Modality", "")
                if s_mod and s_mod not in modalities:
                    modalities.append(s_mod)
                instance_count += len(series.get("Instances", []))
            modality = ",".join(modalities)
        except Exception as exc:  # pragma: no cover - defensive inside Orthanc
            _log(f"Failed to inspect series for study {study_id}: {exc}")

    return {
        "orthancStudyId": study_id,
        "accessionNumber": main_tags.get("AccessionNumber", ""),
        "studyInstanceUID": main_tags.get("StudyInstanceUID", ""),
        "patientId": patient_tags.get("PatientID", ""),
        "modality": modality,
        "instanceCount": instance_count,
    }


def OnStoredInstance(dicom, instanceId: str) -> None:
    """Log key DICOM identifiers whenever a new instance is stored."""
    try:
        tags = json.loads(dicom.GetInstanceSimplifiedJson())
    except Exception:
        tags = {}

    patient_id = tags.get("PatientID", "")
    accession = tags.get("AccessionNumber", "")
    modality = tags.get("Modality", "")
    study_uid = tags.get("StudyInstanceUID", "")

    _log(
        f"OnStoredInstance instance={instanceId} PatientID={patient_id} "
        f"AccessionNumber={accession} Modality={modality} StudyInstanceUID={study_uid}"
    )


def OnStableStudy(studyId: str, tags: dict, metadata: dict) -> None:
    """Notify RIS webhook when a study becomes stable in Orthanc Archive."""
    study_obj = None
    if orthanc is not None:
        try:
            study_obj = json.loads(orthanc.RestApiGet(f"/studies/{studyId}"))
        except Exception as exc:
            _log(f"Failed to read study {studyId} details: {exc}")

    summary = _extract_study_summary(studyId, study_obj)
    payload = {
        "event": "STABLE_STUDY",
        "tier": os.environ.get("PACS_TIER", PACS_TIER),
        "orthancStudyId": studyId,
        "accessionNumber": tags.get("AccessionNumber") or summary["accessionNumber"],
        "studyInstanceUID": tags.get("StudyInstanceUID") or summary["studyInstanceUID"],
        "patientId": tags.get("PatientID") or summary["patientId"],
        "modality": tags.get("Modality") or summary["modality"],
        "instanceCount": summary["instanceCount"],
    }

    webhook_url = os.environ.get("RIS_WEBHOOK_URL", RIS_WEBHOOK_URL)
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        webhook_url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            _log(
                f"STABLE_STUDY webhook delivered status={resp.status} "
                f"accession={payload['accessionNumber']} studyId={studyId}"
            )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        _log(
            f"STABLE_STUDY webhook skipped/offline ({webhook_url}) "
            f"accession={payload['accessionNumber']}: {exc}"
        )


def _on_change(changeType, level, resourceId: str) -> None:
    """Orthanc OnChange dispatcher translating STABLE_STUDY to OnStableStudy."""
    if orthanc is None:
        return
    if changeType == orthanc.ChangeType.STABLE_STUDY:
        try:
            study_obj = json.loads(orthanc.RestApiGet(f"/studies/{resourceId}"))
            tags = {
                **study_obj.get("PatientMainDicomTags", {}),
                **study_obj.get("MainDicomTags", {}),
            }
            metadata = {}
            try:
                metadata = json.loads(
                    orthanc.RestApiGet(f"/studies/{resourceId}/metadata?expand")
                )
            except Exception:
                metadata = {}
            OnStableStudy(resourceId, tags, metadata)
        except Exception as exc:
            _log(f"Error handling STABLE_STUDY for {resourceId}: {exc}")


def _on_study_status(output, uri: str, **request) -> None:
    """Handle GET /ris-sync/study-status/(.*) queries by AccessionNumber."""
    if request.get("method") != "GET":
        output.SendMethodNotAllowed("GET")
        return

    groups = request.get("groups") or ()
    accession = groups[0] if groups else ""
    tier = os.environ.get("PACS_TIER", PACS_TIER)
    base_url = os.environ.get("PUBLIC_BASE_URL", PUBLIC_BASE_URL).rstrip("/")

    if not accession:
        output.AnswerBuffer(
            json.dumps(
                {
                    "available": False,
                    "tier": tier,
                    "accession": "",
                    "orthancStudyId": None,
                    "studyInstanceUID": None,
                    "modality": None,
                    "instanceCount": 0,
                    "stoneViewerUrl": None,
                    "ohifViewerUrl": None,
                    "explorerUrl": None,
                }
            ),
            "application/json",
        )
        return

    try:
        query = {
            "Level": "Study",
            "Query": {"AccessionNumber": accession},
            "Expand": True,
        }
        matches = json.loads(
            orthanc.RestApiPost("/tools/find", json.dumps(query))
        )
    except Exception as exc:
        _log(f"Study status query failed for accession={accession}: {exc}")
        output.SendHttpStatusCode(500)
        return

    if not matches:
        output.AnswerBuffer(
            json.dumps(
                {
                    "available": False,
                    "tier": tier,
                    "accession": accession,
                    "orthancStudyId": None,
                    "studyInstanceUID": None,
                    "modality": None,
                    "instanceCount": 0,
                    "stoneViewerUrl": None,
                    "ohifViewerUrl": None,
                    "explorerUrl": None,
                }
            ),
            "application/json",
        )
        return

    study_obj = matches[0]
    study_id = study_obj.get("ID", "")
    summary = _extract_study_summary(study_id, study_obj)
    study_uid = summary["studyInstanceUID"]

    response_payload = {
        "available": True,
        "tier": tier,
        "accession": summary["accessionNumber"] or accession,
        "orthancStudyId": study_id,
        "studyInstanceUID": study_uid,
        "modality": summary["modality"],
        "instanceCount": summary["instanceCount"],
        "stoneViewerUrl": f"{base_url}/stone-webviewer/index.html?study={study_uid}",
        "ohifViewerUrl": f"{base_url}/ohif/viewer?StudyInstanceUIDs={study_uid}",
        "explorerUrl": f"{base_url}/ui/app/#/studies/{study_id}",
    }
    output.AnswerBuffer(json.dumps(response_payload), "application/json")


if orthanc is not None:
    orthanc.RegisterOnStoredInstanceCallback(OnStoredInstance)
    orthanc.RegisterOnChangeCallback(_on_change)
    orthanc.RegisterRestCallback("/ris-sync/study-status/(.*)", _on_study_status)
