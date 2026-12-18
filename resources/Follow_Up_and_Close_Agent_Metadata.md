# Follow Up & Close Agent – Metadata Specification

**Value chain stage:** 5 | Follow Up & Close (Priority: P1 • #1)
**Business case:** Close incidental finding follow-up gaps
**Target outcomes:** Fewer missed follow-ups • Clear ownership
**Agent fleet:** Recommendation Extraction Agent • Follow-up Coordinator Agent • Overdue Escalation Agent

> This stage is delivered by our completed **Incidental Finding Follow-up Orchestration Agent (IFFA)**.
> **Status:** Draft for discussion. Synthetic/test context only.
> Fields marked ✅ already exist in `RIS_Synthetic_Patient_Records_100.xlsx` and can seed the mock layer.

---

## Contents

1. [Core metadata for the Follow Up & Close Agent](#1-core-metadata-for-the-follow-up--close-agent)
2. [Fleet agent metadata](#2-fleet-agent-metadata)
   - [2A. Recommendation Extraction Agent](#2a-recommendation-extraction-agent)
   - [2B. Follow-up Coordinator Agent](#2b-follow-up-coordinator-agent)
   - [2C. Overdue Escalation Agent](#2c-overdue-escalation-agent)
3. [Shared operational metadata](#3-shared-operational-metadata)
4. [Hand-offs to other stages](#4-hand-offs-to-other-stages)
5. [Example follow-up case record (JSON)](#5-example-follow-up-case-record-json)

---

## 1. Core metadata for the Follow Up & Close Agent

The common **follow-up case record**, created from a signed report and tracked until the case is closed.

| Group | Metadata fields | Standard source |
|---|---|---|
| **Patient & study** | MRN ✅, name ✅, DOB ✅, sex ✅, contact details, accession ✅, Study Instance UID ✅, modality ✅, study date ✅ | HL7 PID/ORU · DICOM |
| **Source report** | Report ID, version, signed date, radiologist, source sentence(s) for each recommendation | HL7 ORU · DICOM SR · FHIR `DiagnosticReport` |
| **Finding (6 fields)** | Finding, location, size, next exam, interval between exams, action | Extracted from report |
| **Comparison** | Comparison status (new / stable / improved / worse), prior study and prior size | Report + Prior Retrieval Agent |
| **Decision** | Suggested outcome (Plan next visit / Return to radiology / Escalate / No further action), doctor's final decision, decided by, decided at, reason if changed | Agent case store |
| **Ownership** | Case owner (role and person), referring provider ✅, follow-up coordinator | FHIR `CareTeam` |
| **Lifecycle** | Case status (open / scheduled / awaiting radiology / escalated / completed / closed), due date, closure reason | Agent case store · FHIR `Task` |

---

## 2. Fleet agent metadata

### 2A. Recommendation Extraction Agent

**Job:** Read the report and turn follow-up recommendations into structured, evidence-linked fields.

| Type | Metadata needed |
|---|---|
| **Inputs** | Final report text or DICOM SR, patient age and risk factors, prior reports |
| **Extraction schema** | Finding, location, size (value + unit), next exam (modality + body part + contrast), interval (value + unit), action, evidence span (start/end character position) |
| **Guideline rules** | Fleischner (lung nodules), ACR incidental findings (adrenal, renal, pancreatic, thyroid, liver, vascular), BI-RADS, Lung-RADS |
| **Safety rules** | Negation detection ("no follow-up needed"), missing interval, conflicting sections, unsupported language → route to human |
| **Outputs** | Structured recommendation, confidence score, suggested outcome, "needs human review" flag with reason |

### 2B. Follow-up Coordinator Agent

**Job:** Turn the approved decision into actions and track them to completion.

| Type | Metadata needed |
|---|---|
| **Inputs** | Approved decision and recommendation from 2A |
| **Action templates** | Per outcome: create follow-up order (Plan next visit), radiology addendum request (Return to radiology), clinical review task (Escalate), closure note (No further action) |
| **Patient contact** | Preferred channel, language, reminder schedule, consent to contact |
| **Order link** | Order ID and accession number of the follow-up exam (from the Order & Access Agent) |
| **Completion rules** | Case completes when the follow-up exam is performed and its report is signed, or when a valid closure reason is recorded |
| **Outputs** | Tasks created, reminders sent, follow-up order status, case status updates |

### 2C. Overdue Escalation Agent

**Job:** Watch due dates and escalate cases that stall, so nothing silently expires.

| Type | Metadata needed |
|---|---|
| **Inputs** | Open cases, due dates, task and order status |
| **Timer rules** | Grace period after due date; reminder points (e.g. due date, +7 days, +14 days); faster timers for urgent findings |
| **Escalation chain** | Coordinator → referring provider → department lead / quality team |
| **Patient status** | Deceased, moved, declined, care transferred (valid closure reasons) |
| **Outputs** | Overdue flag, escalation level, escalation history, final closure reason |

---

## 3. Shared operational metadata

| Area | Metadata |
|---|---|
| **Identity & access** | Roles (radiologist, referring clinician, follow-up coordinator, quality lead), who can approve, modify or reject a recommendation |
| **Integration endpoints** | Reporting system (HL7 ORU / DICOM SR), RIS order interface, EHR FHIR (`Task`, `ServiceRequest`), patient messaging, OHIF / PACS viewer |
| **Human approval** | Every outcome is confirmed by a clinician before any action is taken |
| **Evidence & audit** | Source sentence → AI suggestion → human decision → action → closure, all time-stamped |
| **SLAs & escalation** | Review within 2 working days; urgent findings within hours; overdue rules per finding type |
| **KPIs** | Recall on actionable recommendations (target ≥ 90%), review time per case (< 30 s), % follow-ups completed on time, % ambiguous cases escalated (target 100%), % actions traceable (target 100%) |

---

## 4. Hand-offs to other stages

| From / To | What is passed |
|---|---|
| **Stage 4 → Stage 5** | Final signed report with recommendations |
| **Stage 3 → Stage 5** | Relevant priors to judge stability or growth |
| **Stage 5 → Stage 1** | **Plan next visit:** pre-filled follow-up order (source case ID, finding, recommended exam, interval, due-by date) |
| **Stage 5 → Stage 4** | **Return to radiology:** addendum request; **Escalate:** critical finding to the Critical Result Relay Agent |
| **Stage 5 → Stage 6** | Extraction accuracy and override rates for the AI Performance Sentinel |

---

## 5. Example follow-up case record (JSON)

```json
{
  "case_id": "IFFA-CASE-000123",
  "patient": { "mrn": "TMRN000007", "contact_preference": "SMS" },
  "source": { "accession_number": "TACC2026000007", "report_id": "RPT-2026-000007",
              "evidence": "Known 6 mm RLL nodule is due for its planned 6-12 month CT follow-up." },
  "recommendation": { "finding": "Solid pulmonary nodule", "location": "Right lower lobe", "size": { "value": 6, "unit": "mm" },
                      "next_exam": "CT chest without contrast", "interval": { "value": 6, "unit": "months" },
                      "guideline": "Fleischner 2017", "confidence": 0.93 },
  "comparison": { "status": "stable", "prior_accession": "TACCP20260071" },
  "decision": { "suggested": "Plan next visit", "final": "Plan next visit",
                "decided_by": "Dr. Test Provider 07", "decided_at": "2026-12-08T14:10:00" },
  "actions": { "follow_up_order_id": "ORD-2027-000045", "reminders_sent": 1 },
  "lifecycle": { "status": "scheduled", "due_date": "2027-06-08", "owner": "Follow-up Coordinator", "overdue": false }
}
```

---

*Synthetic example values only. Clinical decisions remain with authorised clinicians.*
