# Acquire & Check Agent – Metadata Specification

**Value chain stage:** 2 | Acquire & Check (Priority: P2)
**Business case:** Right-first-time imaging
**Target outcomes:** Fewer repeats • Consistent quality
**Agent fleet:** Protocol Support Agent • Acquisition QC Agent • Dose Stewardship Agent

> **Status:** Draft for discussion. Synthetic/test context only.
> Fields marked ✅ already exist in `RIS_Synthetic_Patient_Records_100.xlsx` and can seed the mock layer.

---

## Contents

1. [Core metadata for the Acquire & Check Agent](#1-core-metadata-for-the-acquire--check-agent)
2. [Fleet agent metadata](#2-fleet-agent-metadata)
   - [2A. Protocol Support Agent](#2a-protocol-support-agent)
   - [2B. Acquisition QC Agent](#2b-acquisition-qc-agent)
   - [2C. Dose Stewardship Agent](#2c-dose-stewardship-agent)
3. [Shared operational metadata](#3-shared-operational-metadata)
4. [Hand-offs to other stages](#4-hand-offs-to-other-stages)
5. [Example acquisition record (JSON)](#5-example-acquisition-record-json)

---

## 1. Core metadata for the Acquire & Check Agent

The common **acquisition record**, created when the patient arrives at the scanner and updated as images are produced.

| Group | Metadata fields | Standard source |
|---|---|---|
| **Patient & order** | MRN ✅, name ✅, DOB ✅, sex ✅, accession number ✅, Study Instance UID ✅, priority ✅, clinical indication ✅ | HL7 ORM · DICOM MWL |
| **Patient factors** | Weight, height, age, pregnancy status, implants/devices, contrast allergy, eGFR, mobility / ability to hold breath | Patient Prep Agent (Stage 1) · FHIR `Observation` |
| **Procedure** | Requested procedure code and description ✅, modality ✅, body part, laterality, contrast (Y/N) | DICOM (0032,1060), (0008,0060), (0018,0015), (0020,0060) |
| **Equipment** | Station AE title, manufacturer, model, software version, field strength / kVp range, coil or detector used | DICOM (0008,0070), (0008,1090), (0018,1020) |
| **Performed procedure** | MPPS status (in progress / completed / discontinued), start/end time ✅, technologist ID, series list, image count | DICOM MPPS |
| **Image metadata** | Series description, protocol name, slice thickness, pixel spacing, orientation, acquisition parameters (TR/TE, kVp/mAs) | DICOM image headers |
| **Agent tracking** | QC status, repeat requested (Y/N), repeat reason, dose alert (Y/N), owner, next action | Agent case store |

---

## 2. Fleet agent metadata

### 2A. Protocol Support Agent

**Job:** Recommend the right protocol for this patient and indication before scanning starts.

| Type | Metadata needed |
|---|---|
| **Inputs** | Core record (Section 1), clinical indication, ICD-10 codes, prior studies of the same body part |
| **Protocol library** | Protocol ID, name, version, modality, body part, indications covered, sequences/phases, contrast rule, approved by, effective date |
| **Mapping rules** | Indication → protocol rules (e.g. "pulmonary nodule follow-up → low-dose non-contrast chest CT") |
| **Patient adjustments** | Rules for weight, renal function, implants (MR-conditional limits), pregnancy, paediatric |
| **Scanner capability** | Which protocols each scanner supports (field strength, coils, software options) |
| **Outputs** | Recommended protocol, alternative protocol, reason, radiologist approval required (Y/N), approval status |

### 2B. Acquisition QC Agent

**Job:** Check images while the patient is still in the department, so a repeat can happen immediately.

| Type | Metadata needed |
|---|---|
| **Inputs** | DICOM headers and pixel data for each series, MPPS record |
| **Completeness rules** | Expected series and image counts per protocol; missing series; series stopped early |
| **Technical checks** | Correct body part and laterality, slice coverage, orientation, contrast phase timing, motion or artefact score, noise / SNR, field of view |
| **Header consistency** | Patient ID and accession match the order; Study UID consistency; correct station and modality |
| **Thresholds** | Pass / warn / fail limits per check and protocol |
| **Outputs** | QC result per series (pass / warn / fail), issue list, repeat recommendation, technologist acknowledgement, final QC sign-off |

### 2C. Dose Stewardship Agent

**Job:** Track radiation and contrast dose and flag exposures above reference levels.

| Type | Metadata needed |
|---|---|
| **Inputs** | CT / XR dose data: CTDIvol, DLP, DAP, kVp, mAs, exposure index, number of acquisitions |
| **Dose sources** | DICOM Radiation Dose Structured Report (RDSR), dose screen secondary capture, MPPS dose fields |
| **Reference levels** | Diagnostic reference levels (DRLs) per protocol, body part and patient size; local alert thresholds |
| **Patient history** | Cumulative dose from prior exams; pregnancy status; paediatric flag |
| **Contrast data** | Agent, volume, injection rate, eGFR, adverse reaction (Y/N) |
| **Outputs** | Dose vs. DRL comparison, alert (Y/N), alert reason, reviewer, review outcome, trend report per scanner/protocol |

---

## 3. Shared operational metadata

| Area | Metadata |
|---|---|
| **Identity & access** | Roles (technologist, radiologist, physicist, QC lead), permissions per agent action |
| **Integration endpoints** | MWL and MPPS AE titles/ports, PACS storage (C-STORE) endpoint, dose registry endpoint |
| **Human approval** | Protocol changes and repeat scans need technologist or radiologist approval |
| **Evidence & audit** | Log of protocol chosen, QC results, repeats and dose alerts with timestamps |
| **SLAs & escalation** | QC result before patient leaves (e.g. < 5 minutes after last series); dose alert review within 24 h |
| **KPIs** | Repeat/reject rate, QC pass rate, protocol deviation rate, % exams above DRL, time from scan end to QC sign-off |

---

## 4. Hand-offs to other stages

| From / To | What is passed |
|---|---|
| **Stage 1 → Stage 2** | Order, patient prep status, safety screening, contrast readiness |
| **Stage 2 → Stage 3** | QC-passed study, series list, protocol used, QC notes for the reader |
| **Stage 2 → Stage 6** | Scanner faults, repeated artefacts by scanner (possible service issue) |

---

## 5. Example acquisition record (JSON)

```json
{
  "patient": { "mrn": "TMRN000003", "weight_kg": 78, "egfr": 82, "pregnant": false, "implants": [] },
  "order": { "accession_number": "TACC2026000003", "study_instance_uid": "2.25.123456789", "priority": "routine",
             "indication": "Right lower quadrant pain" },
  "procedure": { "modality": "CT", "body_part": "ABDOMEN", "contrast": true,
                 "protocol_recommended": "CT-ABD-PEL-PV-v3", "protocol_used": "CT-ABD-PEL-PV-v3" },
  "equipment": { "station_ae": "CT_SCANNER1", "manufacturer": "Synthetic", "model": "CT-128" },
  "mpps": { "status": "COMPLETED", "start": "2026-12-04T10:05:00", "end": "2026-12-04T10:14:00", "technologist": "TECH-014" },
  "qc": { "result": "PASS", "issues": [], "repeat_requested": false, "signed_off_by": "TECH-014" },
  "dose": { "ctdivol_mgy": 11.2, "dlp_mgycm": 520, "drl_dlp_mgycm": 600, "alert": false },
  "agent_tracking": { "owner": "Acquisition QC Agent", "next_action": "Release to reading", "sla_breach": false }
}
```

---

*Synthetic example values only. Clinical decisions remain with authorised clinicians.*
