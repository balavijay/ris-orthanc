# Order & Access Agent – Metadata Specification

**Value chain stage:** 1 | Order & Access (Priority: P1 • #3)
**Business case:** Recover capacity and reduce delays
**Target outcomes:** Fewer no-shows • Better utilisation
**Agent fleet:** Referral Completeness Agent • Scheduling & Capacity Agent • Patient Preparation Agent

> **Status:** Draft for discussion. Synthetic/test context only.
> Fields marked ✅ already exist in `RIS_Synthetic_Patient_Records_100.xlsx` and can seed the mock layer.

---

## Contents

1. [Core metadata for the Order & Access Agent](#1-core-metadata-for-the-order--access-agent)
2. [Fleet agent metadata](#2-fleet-agent-metadata)
   - [2A. Referral Completeness Agent](#2a-referral-completeness-agent)
   - [2B. Scheduling & Capacity Agent](#2b-scheduling--capacity-agent)
   - [2C. Patient Preparation Agent](#2c-patient-preparation-agent)
3. [Shared operational metadata](#3-shared-operational-metadata)
4. [Integration with the Incidental Finding Follow-up Agent](#4-integration-with-the-incidental-finding-follow-up-agent)
5. [Example order record (JSON)](#5-example-order-record-json)

---

## 1. Core metadata for the Order & Access Agent

This is the common **order record** that every agent in the fleet reads and updates.

| Group | Metadata fields | Standard source |
|---|---|---|
| **Patient identity** | MRN ✅, legal name ✅, date of birth ✅, sex ✅, EMPI / enterprise ID, phone, email, preferred language, communication preference (SMS / call / portal) | HL7 PID · FHIR `Patient` |
| **Order** | Order ID, accession number ✅, Study Instance UID ✅, order date/time, order status (new / held / scheduled / cancelled), priority ✅ (STAT / urgent / routine) | HL7 ORC/OBR · FHIR `ServiceRequest` |
| **Procedure** | Requested procedure code (CPT / LOINC) and description ✅, modality ✅, body part, laterality, contrast (Y/N), sedation required (Y/N) | HL7 OBR · DICOM (0032,1060), (0008,0060) |
| **Clinical context** | Clinical indication ✅, ICD-10 diagnosis codes, relevant history, follow-up source (e.g. "follow-up from IFFA case #") | HL7 OBR-31 · FHIR `Condition` |
| **Referrer** | Referring provider name ✅, NPI, contact details, ordering department | HL7 ORC-12 · FHIR `Practitioner` |
| **Insurance & authorisation** | Payer, plan, member ID, prior authorisation required (Y/N), authorisation number, authorisation status, authorisation expiry date | HL7 IN1 · FHIR `Coverage` |
| **Location & time** | Facility ✅, preferred site, scheduled date/time ✅, performed start time ✅, clinical due-by date (e.g. "within 2 weeks") | FHIR `Appointment` |
| **Agent tracking** | Order age (days), reschedule count, no-show history, current owner, next action, SLA breach flag | Agent case store |

---

## 2. Fleet agent metadata

### 2A. Referral Completeness Agent

**Job:** Make sure an order is complete and valid before it reaches scheduling.

| Type | Metadata needed |
|---|---|
| **Inputs** | Core order record (Section 1) |
| **Completeness rules** | Mandatory fields per procedure. Example: CT with contrast requires indication, eGFR/creatinine and allergy status |
| **Clinical validity** | Indication-to-procedure appropriateness rules (ACR Appropriateness Criteria / CDS score); ICD-10 codes support the CPT code |
| **Authorisation rules** | Payer rules: which procedures require prior authorisation and typical turnaround time |
| **Duplicate check** | Patient's recent and pending orders for the same body part and modality, to flag duplicate or redundant orders |
| **Outputs** | Completeness status (complete / incomplete / invalid), list of missing items, query sent to referrer, response due date |

### 2B. Scheduling & Capacity Agent

**Job:** Match complete orders to the right slot and fill unused capacity.

| Type | Metadata needed |
|---|---|
| **Resource master** | Modality / scanner ID, AE title, site, capability (e.g. 3T MRI, cardiac CT, bore size, weight limit), status (up / down / maintenance) |
| **Calendar** | Slot templates by modality and protocol, slot length per procedure, opening hours, blocked or reserved slots (urgent, inpatient) |
| **Staffing** | Technologist rota and skills; radiologist cover (required for contrast and sedation) |
| **Demand** | Open order queue, priority, clinical due-by date, waiting time per order |
| **Patient constraints** | Preferred site, preferred date/time windows, transport needs, interpreter needs |
| **Performance history** | No-show rate by patient, procedure and time slot; cancellation reasons; slot utilisation % |
| **Outputs** | Proposed slot, alternative slots, booking status, backfill candidates for cancelled slots |
| **Standards** | FHIR `Schedule` / `Slot` / `Appointment` · HL7 SIU · DICOM Modality Worklist (`.wl` files in the mock layer) |

### 2C. Patient Preparation Agent

**Job:** Make sure the patient arrives ready, so slots are not lost to last-minute cancellations.

| Type | Metadata needed |
|---|---|
| **Prep instructions master** | Per procedure: fasting hours, hydration, bowel prep, medication holds (e.g. metformin with contrast), arrival time before scan |
| **Safety screening** | MRI safety form status, implants/devices with MR-conditional status, pregnancy status, claustrophobia, weight |
| **Contrast readiness** | Allergy history, eGFR/creatinine with test date, premedication required |
| **Sedation / anaesthesia** | Sedation required, consent status, escort/driver confirmed |
| **Communication log** | Reminder schedule (e.g. 72 h / 24 h), channel, sent and delivered status, patient confirmation, prep acknowledged (Y/N) |
| **Outputs** | Readiness status (ready / at risk / not ready), outstanding items, escalation to coordinator |

---

## 3. Shared operational metadata

Taken from the **Shared Foundation** (DICOM / HL7 / FHIR integration • Identity & access • Evidence & audit • Human approval).

| Area | Metadata |
|---|---|
| **Identity & access** | User and role (scheduler, coordinator, technologist, radiologist), permissions per agent action, service accounts per system |
| **Integration endpoints** | HL7 interfaces (ORM / SIU / ADT), FHIR server URL, MWL AE title and port, RIS / EHR identifiers |
| **Human approval** | Actions that need approval (cancel, reschedule, patient contact), approver role, approval timestamp |
| **Evidence & audit** | Event log for every decision: who, what, when, source data and agent reasoning |
| **SLAs & escalation** | Turnaround targets per priority, escalation path and timers, overdue rules |
| **KPIs** | No-show rate, slot utilisation %, order-to-scheduled time, order-to-exam time, incomplete-order rate, prep-related cancellations |

---

## 4. Integration with the Incidental Finding Follow-up Agent

The **Incidental Finding Follow-up Orchestration Agent** (Stage 5 | Follow Up & Close, P1 • #1) is a key source of new orders for this fleet.

When the doctor selects **Plan next visit**, the Order & Access Agent should receive a pre-filled order containing:

| Field | Example |
|---|---|
| Source case ID | `IFFA-CASE-000123` |
| Source finding | 8 mm right upper-lobe pulmonary nodule |
| Recommended exam | CT chest without contrast |
| Interval | 6–12 months |
| Clinical due-by date | Calculated from report date + interval |
| Priority | Routine |

This closes the loop between Stage 5 and Stage 1: a recommendation becomes a **booked and completed exam**, not just a note in a report.

```
Report → IFFA Agent → Doctor: "Plan next visit"
       → Order & Access Agent
           → Referral Completeness → Scheduling & Capacity → Patient Preparation
       → Exam completed → IFFA case closed
```

---

## 5. Example order record (JSON)

```json
{
  "patient": {
    "mrn": "TMRN000001",
    "empi": "EMPI-000001",
    "name": "TestFamily001^SyntheticPatient001",
    "dob": "1975-04-12",
    "sex": "M",
    "phone": "+1-555-0100",
    "preferred_language": "en",
    "contact_preference": "SMS"
  },
  "order": {
    "order_id": "ORD-2026-000001",
    "accession_number": "TACC2026000001",
    "study_instance_uid": "2.25.123456789",
    "ordered_at": "2026-12-01T09:30:00",
    "status": "new",
    "priority": "routine"
  },
  "procedure": {
    "code": "71250",
    "code_system": "CPT",
    "description": "CT chest without contrast",
    "modality": "CT",
    "body_part": "CHEST",
    "laterality": null,
    "contrast": false,
    "sedation": false
  },
  "clinical": {
    "indication": "Follow-up of 8 mm RUL pulmonary nodule",
    "icd10": ["R91.1"],
    "follow_up_source": "IFFA-CASE-000123"
  },
  "referrer": {
    "name": "Dr. Test Provider 01",
    "npi": "0000000001",
    "department": "Pulmonology"
  },
  "insurance": {
    "payer": "Synthetic Health Plan",
    "member_id": "MEM-000001",
    "prior_auth_required": true,
    "auth_number": null,
    "auth_status": "pending",
    "auth_expiry": null
  },
  "scheduling": {
    "facility": "North Test Medical Center",
    "preferred_site": "North Test Medical Center",
    "due_by": "2027-06-01",
    "scheduled_at": null
  },
  "agent_tracking": {
    "order_age_days": 0,
    "reschedule_count": 0,
    "no_show_history": 0,
    "owner": "Referral Completeness Agent",
    "next_action": "Verify prior authorisation",
    "sla_breach": false
  }
}
```

---

*Synthetic example values only. Clinical decisions remain with authorised clinicians.*
