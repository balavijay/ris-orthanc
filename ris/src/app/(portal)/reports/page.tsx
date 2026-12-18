'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  ClipboardCheck,
  ExternalLink,
  Eye,
  FileClock,
  FileText,
  History,
  Loader2,
  Printer,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AllergyBadge,
  ModalityBadge,
  PacsTierBadge,
  PriorityBadge,
  ReportStatusBadge,
  formatDate,
  formatDateTime,
} from '@/components/ClinicalBadges';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import { ViewerButtons } from '@/components/ViewerButtons';
import type {
  AcquireCheckRecord,
  AiDraft,
  AuditLog,
  FollowUpCase,
  Patient,
  PatientDetailResponse,
  RadiologyOrderWithContext,
  RadiologyReport,
  RadiologyReportWithContext,
  ReportStatus,
  SessionUser,
} from '@/lib/types';

interface ReportTemplate {
  label: string;
  modality: string;
  technique: string;
  findings: string;
  impression: string;
}

const REPORT_TEMPLATES: ReportTemplate[] = [
  {
    label: 'CT Chest Normal',
    modality: 'CT',
    technique:
      'Helical CT of the thorax performed following intravenous administration of non-ionic iodinated contrast with multiplanar reconstructions.',
    findings:
      'Lungs and airways are clear without focal consolidation, pulmonary nodule, or pleural effusion. No central pulmonary embolism identified. Mediastinal and hilar lymph nodes are within normal size limits. Heart size is normal without pericardial effusion.',
    impression:
      'No acute cardiopulmonary abnormality. No pulmonary embolism.',
  },
  {
    label: 'MRI Brain Normal',
    modality: 'MR',
    technique:
      'Multiplanar multisequence MRI of the brain performed on a 1.5T/3.0T magnet prior to and following intravenous gadolinium contrast.',
    findings:
      'No acute territorial infarction on diffusion-weighted imaging. No intracranial hemorrhage, mass effect, or midline shift. Ventricles and sulci are normal in caliber. No abnormal parenchymal or leptomeningeal enhancement.',
    impression:
      'Normal MRI of the brain; no acute infarct, hemorrhage, or mass.',
  },
  {
    label: 'CR/DX Chest Clear',
    modality: 'CR',
    technique: 'PA and lateral radiographs of the chest.',
    findings:
      'Cardiomediastinal silhouette is normal in size and contour. Lungs are well expanded and clear without focal consolidation, pneumothorax, or pleural effusion. Osseous structures are unremarkable.',
    impression: 'No acute cardiopulmonary process.',
  },
  {
    label: 'US Abdomen Normal',
    modality: 'US',
    technique:
      'Grayscale and color Doppler ultrasound evaluation of the right upper quadrant and abdomen.',
    findings:
      'Liver is normal in size and echogenicity without focal lesion. Gallbladder is distended without wall thickening, gallstones, or pericholecystic fluid. Common bile duct is normal in caliber. Kidneys and spleen are unremarkable.',
    impression: 'Unremarkable abdominal ultrasound.',
  },
];

type SelectedCase =
  | { kind: 'pending'; order: RadiologyOrderWithContext }
  | { kind: 'report'; report: RadiologyReportWithContext };

type QueueTab = 'ALL' | 'FINALIZED' | 'CRITICAL_UNACK' | 'DISTRIBUTED';

interface PrintableReportModel {
  report_id: string;
  record_id: string;
  accession_number: string;
  mrn: string;
  patient_name: string;
  date_of_birth: string | null;
  administrative_sex: string | null;
  modality: string;
  requested_procedure_description: string;
  clinical_indication: string | null;
  clinical_history: string | null;
  technique: string | null;
  findings: string | null;
  impression: string | null;
  critical_finding_flag: number;
  critical_acknowledged: number;
  critical_ack_by: string | null;
  critical_ack_at: string | null;
  report_status: string;
  radiologist_name: string | null;
  radiologist_id: string | null;
  signed_date_time: string | null;
  ai_assisted: number;
  distributed_channels: string | null;
  distributed_at: string | null;
}

const DISTRIBUTE_CHANNEL_OPTIONS = [
  { id: 'Portal', label: 'Referring Physician Portal', defaultChecked: true },
  { id: 'EMR', label: 'EMR (HL7 ORU^R01)', defaultChecked: true },
  { id: 'Patient SMS/Email', label: 'Patient SMS / Email', defaultChecked: false },
  { id: 'Print', label: 'Print & Courier', defaultChecked: false },
];

function confidenceStrokeColor(conf: number): string {
  if (conf >= 85) return '#10b981'; // emerald-500
  if (conf >= 70) return '#f59e0b'; // amber-500
  return '#f43f5e'; // rose-500
}

function confidenceTextClass(conf: number): string {
  if (conf >= 85) return 'text-emerald-700';
  if (conf >= 70) return 'text-amber-700';
  return 'text-rose-700';
}

function confidenceBarClass(conf: number): string {
  if (conf >= 85) return 'bg-emerald-500';
  if (conf >= 70) return 'bg-amber-500';
  return 'bg-rose-500';
}

function severityBadgeClass(severity: string): string {
  const s = (severity || '').toLowerCase();
  if (s === 'critical') return 'bg-rose-600 text-white ring-rose-700';
  if (s === 'high') return 'bg-amber-100 text-amber-900 ring-amber-300';
  if (s === 'moderate') return 'bg-sky-100 text-sky-900 ring-sky-300';
  return 'bg-emerald-50 text-emerald-800 ring-emerald-200';
}

function followUpBandBadgeClass(
  band?: string | null,
  uiColor?: string | null
): string {
  const c = (uiColor || '').toUpperCase();
  const b = (band || '').toUpperCase();
  if (c === 'GREEN' || b === 'HIGH') {
    return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-300 hover:bg-emerald-100';
  }
  if (c === 'AMBER' || b === 'MEDIUM') {
    return 'bg-amber-50 text-amber-800 ring-1 ring-amber-300 hover:bg-amber-100';
  }
  if (c === 'ORANGE' || b === 'LOW') {
    return 'bg-orange-50 text-orange-800 ring-1 ring-orange-300 hover:bg-orange-100';
  }
  return 'bg-rose-100 text-rose-800 ring-1 ring-rose-300 hover:bg-rose-200';
}

function IffaFollowUpBadge({
  followUpCase,
  compact = false,
}: {
  followUpCase?: FollowUpCase | null;
  compact?: boolean;
}) {
  if (!followUpCase) return null;
  const band = (followUpCase.confidence_band || 'UNKNOWN').toUpperCase();
  const score = Math.round(Number(followUpCase.confidence_score ?? 0));
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Link
        href={`/follow-ups?caseId=${encodeURIComponent(followUpCase.case_id)}`}
        onClick={(e) => e.stopPropagation()}
        title={`IFFA Case ${followUpCase.case_id} · ${followUpCase.finding} (${followUpCase.status})`}
        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-bold transition ${
          compact ? 'text-[9px]' : 'text-[10px]'
        } ${followUpBandBadgeClass(followUpCase.confidence_band, followUpCase.ui_color)}`}
      >
        <ClipboardCheck className={compact ? 'h-2.5 w-2.5' : 'h-3 w-3'} />
        IFFA {score} · {band}
      </Link>
      {followUpCase.addendum_requested === 1 && (
        <span
          className={`inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-900 ring-1 ring-amber-300 ${
            compact ? 'text-[9px]' : 'text-[10px]'
          }`}
        >
          Addendum Req
        </span>
      )}
    </span>
  );
}

function AcquireCheckHandoffBadges({
  acquireCheck,
  compact = false,
}: {
  acquireCheck?: AcquireCheckRecord | null;
  compact?: boolean;
}) {
  if (!acquireCheck) return null;
  const payload = acquireCheck.payload;
  const qcResult = (
    acquireCheck.qc_result ||
    payload?.acquisition_qc?.result ||
    ''
  )
    .trim()
    .toUpperCase();
  const doseAlert =
    acquireCheck.dose_alert === 1 || Boolean(payload?.dose_stewardship?.alert);
  const repeatReq =
    acquireCheck.repeat_requested === 1 ||
    Boolean(payload?.acquisition_qc?.repeat_requested);
  const protocolId =
    payload?.acquisition_qc?.protocol_used ||
    payload?.handoffs?.stage3_reading?.protocol_used ||
    acquireCheck.recommended_protocol_id ||
    payload?.protocol_support?.recommended_protocol_id ||
    '';
  const protocolName =
    payload?.handoffs?.stage3_reading?.protocol_name ||
    acquireCheck.recommended_protocol_name ||
    payload?.protocol_support?.recommended_protocol_name ||
    '';
  const qcNotes =
    payload?.acquisition_qc?.qc_notes_for_reader ||
    payload?.handoffs?.stage3_reading?.qc_notes ||
    '';
  const readyForReading =
    payload?.handoffs?.stage3_reading?.ready_for_reading ??
    payload?.ready_for_reading;

  if (!qcResult && !doseAlert && !repeatReq && !protocolId && !protocolName) {
    return null;
  }

  const qcBadgeClass =
    qcResult === 'PASS'
      ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
      : qcResult === 'WARN'
        ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-300'
        : qcResult === 'FAIL'
          ? 'bg-rose-100 text-rose-800 ring-1 ring-rose-300'
          : 'bg-purple-50 text-purple-800 ring-1 ring-purple-200';

  const protocolLabel = protocolId || protocolName;
  const protocolTooltip = [
    protocolId && protocolName
      ? `${protocolId} — ${protocolName}`
      : protocolId || protocolName,
    qcNotes ? `QC Notes: ${qcNotes}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {qcResult && (
        <span
          title={qcNotes || `Acquisition QC: ${qcResult}`}
          className={`inline-flex items-center rounded px-1.5 py-0.5 font-bold uppercase ${
            compact ? 'text-[9px]' : 'text-[10px]'
          } ${qcBadgeClass}`}
        >
          QC {qcResult}
        </span>
      )}
      {doseAlert && (
        <span
          title={
            payload?.dose_stewardship?.alert_reason ||
            payload?.dose_stewardship?.summary ||
            'Dose Stewardship Alert'
          }
          className={`inline-flex items-center rounded bg-rose-100 px-1.5 py-0.5 font-bold text-rose-800 ring-1 ring-rose-300 ${
            compact ? 'text-[9px]' : 'text-[10px]'
          }`}
        >
          Dose Alert
        </span>
      )}
      {repeatReq && (
        <span
          title={
            payload?.acquisition_qc?.repeat_reason ||
            'Repeat scan requested in Stage 2'
          }
          className={`inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-900 ring-1 ring-amber-300 ${
            compact ? 'text-[9px]' : 'text-[10px]'
          }`}
        >
          Repeat Req
        </span>
      )}
      {protocolLabel && (
        <span
          title={protocolTooltip}
          className={`inline-flex max-w-[160px] items-center truncate rounded bg-purple-50 px-1.5 py-0.5 font-mono font-semibold text-purple-800 ring-1 ring-purple-200 ${
            compact ? 'text-[9px]' : 'text-[10px]'
          }`}
        >
          {protocolLabel}
        </span>
      )}
      {!compact && readyForReading === false && (
        <span
          title={
            payload?.handoffs?.stage3_reading?.hold_reason ||
            'Stage 2 QC hold — review before signing'
          }
          className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300"
        >
          Stage 2 Hold
        </span>
      )}
    </span>
  );
}

function ConfidenceRing({ confidence }: { confidence: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(confidence)));
  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;
  const stroke = confidenceStrokeColor(clamped);

  return (
    <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
      <svg className="h-16 w-16 -rotate-90" viewBox="0 0 68 68">
        <circle
          cx="34"
          cy="34"
          r={radius}
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="6"
        />
        <circle
          cx="34"
          cy="34"
          r={radius}
          fill="none"
          stroke={stroke}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-500"
        />
      </svg>
      <span
        className={`absolute text-sm font-extrabold ${confidenceTextClass(clamped)}`}
      >
        {clamped}%
      </span>
    </div>
  );
}

export default function ReportsPage() {
  const [reports, setReports] = useState<RadiologyReportWithContext[]>([]);
  const [pendingOrders, setPendingOrders] = useState<
    RadiologyOrderWithContext[]
  >([]);
  const [counts, setCounts] = useState({
    totalReports: 0,
    pendingCount: 0,
    preliminaryCount: 0,
    finalCount: 0,
    criticalCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  const [queueTab, setQueueTab] = useState<QueueTab>('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [modality, setModality] = useState('ALL');
  const [search, setSearch] = useState('');

  const [selected, setSelected] = useState<SelectedCase | null>(null);
  const [clinicalHistory, setClinicalHistory] = useState('');
  const [technique, setTechnique] = useState('');
  const [findings, setFindings] = useState('');
  const [impression, setImpression] = useState('');
  const [criticalFlag, setCriticalFlag] = useState(false);
  const [aiAssistedFlag, setAiAssistedFlag] = useState(false);
  const [saving, setSaving] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [extractingFollowUp, setExtractingFollowUp] = useState(false);

  // PersistAI RadAssist state
  const [aiDraftMap, setAiDraftMap] = useState<Record<string, AiDraft>>({});
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiStepIndex, setAiStepIndex] = useState(0);
  const [checkedFindings, setCheckedFindings] = useState<boolean[]>([]);

  // Prior exams cache per MRN & Read-only Prior Exam Results modal
  const [patientHistoryCache, setPatientHistoryCache] = useState<
    Record<string, PatientDetailResponse>
  >({});
  const [priorResultModal, setPriorResultModal] = useState<{
    order: RadiologyOrderWithContext;
    report: RadiologyReport;
    patient: Patient;
  } | null>(null);

  // Printable report & Distribute modals
  const [printableReport, setPrintableReport] =
    useState<PrintableReportModel | null>(null);
  const [acknowledging, setAcknowledging] = useState(false);

  const [distributeTarget, setDistributeTarget] =
    useState<PrintableReportModel | null>(null);
  const [selectedChannels, setSelectedChannels] = useState<string[]>([
    'Portal',
    'EMR',
  ]);
  const [distributing, setDistributing] = useState(false);

  // Audit Trail modal state
  const [auditTrailOpen, setAuditTrailOpen] = useState(false);
  const [auditTrailLogs, setAuditTrailLogs] = useState<AuditLog[]>([]);
  const [auditTrailLoading, setAuditTrailLoading] = useState(false);
  const [auditTrailError, setAuditTrailError] = useState<string | null>(null);
  const [auditTrailSearch, setAuditTrailSearch] = useState('');

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) setCurrentUser(d.user);
      })
      .catch(() => {});
  }, []);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (criticalOnly) qs.set('critical', 'true');
      if (modality !== 'ALL') qs.set('modality', modality);
      if (search.trim()) qs.set('search', search.trim());
      const res = await fetch(`/api/reports?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        const repList: RadiologyReportWithContext[] = json.reports || [];
        const pendList: RadiologyOrderWithContext[] = json.pendingOrders || [];
        setReports(repList);
        setPendingOrders(pendList);
        setCounts(
          json.counts || {
            totalReports: repList.length,
            pendingCount: pendList.length,
            preliminaryCount: 0,
            finalCount: 0,
            criticalCount: 0,
          }
        );

        // Hydrate AI draft cache from response
        setAiDraftMap((prev) => {
          const next = { ...prev };
          for (const o of pendList) {
            if (o.ai_draft) next[o.record_id] = o.ai_draft;
          }
          for (const r of repList) {
            if (r.ai_draft) next[r.record_id] = r.ai_draft;
          }
          return next;
        });

        setSelected((prev) => {
          if (prev?.kind === 'report') {
            const match = repList.find(
              (r) => r.report_id === prev.report.report_id
            );
            if (match) return { kind: 'report', report: match };
          }
          if (prev?.kind === 'pending') {
            const matchRep = repList.find(
              (r) => r.record_id === prev.order.record_id
            );
            if (matchRep) return { kind: 'report', report: matchRep };
            const matchPend = pendList.find(
              (o) => o.record_id === prev.order.record_id
            );
            if (matchPend) return { kind: 'pending', order: matchPend };
          }
          if (pendList.length > 0) {
            return { kind: 'pending', order: pendList[0] };
          }
          if (repList.length > 0) {
            return { kind: 'report', report: repList[0] };
          }
          return null;
        });
        return { repList, pendList };
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [statusFilter, criticalOnly, modality, search]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadReports();
    }, 180);
    return () => clearTimeout(t);
  }, [loadReports]);

  const activeCase = selected
    ? selected.kind === 'pending'
      ? selected.order
      : selected.report
    : null;

  const activeRecordId = activeCase?.record_id ?? null;
  const activeDraft: AiDraft | null = activeRecordId
    ? aiDraftMap[activeRecordId] ?? activeCase?.ai_draft ?? null
    : null;

  // Sync editor fields when selected case changes
  useEffect(() => {
    if (!selected) return;
    if (selected.kind === 'pending') {
      const o = selected.order;
      setClinicalHistory(
        o.clinical_indication || `${o.requested_procedure_description}`
      );
      setTechnique(
        `${o.modality} ${o.body_site || ''} ${o.contrast_planned === 'Y' ? 'with contrast' : 'without contrast'}`.trim()
      );
      setFindings('');
      setImpression('');
      setCriticalFlag(false);
      setAiAssistedFlag(false);
    } else {
      const r = selected.report;
      setClinicalHistory(r.clinical_history || r.clinical_indication || '');
      setTechnique(r.technique || '');
      setFindings(r.findings || '');
      setImpression(r.impression || '');
      setCriticalFlag(Boolean(r.critical_finding_flag));
      setAiAssistedFlag(Boolean(r.ai_assisted));
    }
  }, [selected]);

  // Reset audit trail modal when selected record changes
  useEffect(() => {
    setAuditTrailOpen(false);
    setAuditTrailLogs([]);
    setAuditTrailError(null);
    setAuditTrailSearch('');
  }, [activeRecordId]);

  const fetchAuditTrail = useCallback(
    async (targetCase: RadiologyOrderWithContext | RadiologyReportWithContext) => {
      setAuditTrailLoading(true);
      setAuditTrailError(null);
      try {
        const qs = new URLSearchParams({
          recordId: targetCase.record_id,
          accessionNumber: targetCase.accession_number,
          limit: '500',
        });
        if (targetCase.study_instance_uid) {
          qs.set('studyInstanceUid', targetCase.study_instance_uid);
        }
        const res = await fetch(`/api/audit-logs?${qs.toString()}`, {
          cache: 'no-store',
        });
        const json = await res.json();
        if (!res.ok) {
          setAuditTrailError(
            json.error || `Failed to load audit trail (HTTP ${res.status})`
          );
          setAuditTrailLogs([]);
          return;
        }
        setAuditTrailLogs(Array.isArray(json.logs) ? json.logs : []);
      } catch (err) {
        setAuditTrailError(
          err instanceof Error ? err.message : 'Unable to reach audit log service'
        );
        setAuditTrailLogs([]);
      } finally {
        setAuditTrailLoading(false);
      }
    },
    []
  );

  function handleOpenAuditTrail() {
    if (!activeCase) return;
    setAuditTrailSearch('');
    setAuditTrailOpen(true);
    void fetchAuditTrail(activeCase);
  }

  const filteredAuditLogs = useMemo(() => {
    const q = auditTrailSearch.trim().toLowerCase();
    if (!q) return auditTrailLogs;
    return auditTrailLogs.filter((log) => {
      const hay = [
        log.event_type,
        log.actor_username,
        log.details,
        log.source_tier,
        log.target_tier,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [auditTrailLogs, auditTrailSearch]);

  // Reset finding checkboxes whenever active draft changes
  useEffect(() => {
    if (activeDraft?.findings) {
      setCheckedFindings(activeDraft.findings.map(() => true));
    } else {
      setCheckedFindings([]);
    }
  }, [activeDraft?.id, activeDraft?.created_at, activeDraft?.findings]);

  // Fetch patient prior exams when activeCase.mrn changes
  useEffect(() => {
    const mrn = activeCase?.mrn;
    if (!mrn || patientHistoryCache[mrn]) return;
    fetch(`/api/patients/${encodeURIComponent(mrn)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: PatientDetailResponse | null) => {
        if (json?.patient) {
          setPatientHistoryCache((prev) => ({ ...prev, [mrn]: json }));
        }
      })
      .catch(() => {});
  }, [activeCase?.mrn, patientHistoryCache]);

  const canSign =
    currentUser?.role === 'RADIOLOGIST' || currentUser?.role === 'ADMIN';
  const canAckOrDistribute =
    currentUser?.role === 'RADIOLOGIST' ||
    currentUser?.role === 'ADMIN' ||
    currentUser?.role === 'DOCTOR';

  // Filtered queue lists based on queueTab
  const visiblePending = useMemo(() => {
    if (queueTab !== 'ALL') return [];
    return pendingOrders;
  }, [queueTab, pendingOrders]);

  const visibleReports = useMemo(() => {
    if (queueTab === 'FINALIZED') {
      return reports.filter((r) => r.report_status === 'Final');
    }
    if (queueTab === 'CRITICAL_UNACK') {
      return reports.filter(
        (r) => r.critical_finding_flag === 1 && !r.critical_acknowledged
      );
    }
    if (queueTab === 'DISTRIBUTED') {
      return reports.filter((r) => Boolean(r.distributed_channels?.trim()));
    }
    return reports;
  }, [queueTab, reports]);

  const criticalUnackCount = useMemo(
    () =>
      reports.filter(
        (r) => r.critical_finding_flag === 1 && !r.critical_acknowledged
      ).length,
    [reports]
  );

  const distributedCount = useMemo(
    () => reports.filter((r) => Boolean(r.distributed_channels?.trim())).length,
    [reports]
  );

  const priorExams = useMemo(() => {
    if (!activeCase) return [];
    const detail = patientHistoryCache[activeCase.mrn];
    if (!detail) return [];
    const repByRecord = new Map<string, RadiologyReport>();
    for (const r of detail.reports) {
      repByRecord.set(r.record_id, r);
    }
    return detail.orders
      .filter((o) => o.record_id !== activeCase.record_id)
      .map((o) => ({
        order: o,
        report: repByRecord.get(o.record_id) ?? null,
        patient: detail.patient,
      }));
  }, [activeCase, patientHistoryCache]);

  async function saveReport(targetStatus: ReportStatus, advanceNext = false) {
    if (!selected) return;
    const savedRecordId =
      selected.kind === 'pending'
        ? selected.order.record_id
        : selected.report.record_id;

    setSaving(true);
    try {
      const isNew = selected.kind === 'pending';
      const url = isNew
        ? '/api/reports'
        : `/api/reports/${encodeURIComponent(selected.report.report_id)}`;
      const method = isNew ? 'POST' : 'PATCH';
      const payload = {
        ...(isNew ? { record_id: selected.order.record_id } : {}),
        clinical_history: clinicalHistory,
        technique,
        findings,
        impression,
        critical_finding_flag: criticalFlag ? 1 : 0,
        report_status: targetStatus,
        ai_assisted: aiAssistedFlag ? 1 : 0,
      };
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Could not save report',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Report ${targetStatus} saved (${json.report?.accession_number})`,
        description: criticalFlag
          ? 'Critical finding flag recorded in RIS'
          : undefined,
      });

      // Invalidate patient cache so prior exams reflect updated status
      if (activeCase?.mrn) {
        setPatientHistoryCache((prev) => {
          const copy = { ...prev };
          delete copy[activeCase.mrn];
          return copy;
        });
      }

      const refreshed = await loadReports();
      if (advanceNext && refreshed) {
        const nextPending = refreshed.pendList.find(
          (o) => o.record_id !== savedRecordId
        );
        if (nextPending) {
          setSelected({ kind: 'pending', order: nextPending });
          return;
        }
        const nextPrelim = refreshed.repList.find(
          (r) =>
            r.record_id !== savedRecordId && r.report_status !== 'Final'
        );
        if (nextPrelim) {
          setSelected({ kind: 'report', report: nextPrelim });
          return;
        }
        pushToast({
          type: 'info',
          title: 'Reading queue complete',
          description: 'No additional unread or preliminary exams remain.',
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerateAi(regenerate: boolean) {
    if (!activeCase || !canSign) return;
    setAiGenerating(true);
    setAiStepIndex(0);

    const apiPromise = fetch('/api/ai/provisional-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        record_id: activeCase.record_id,
        regenerate,
      }),
    }).then(async (res) => {
      const json = await res.json();
      return { ok: res.ok, status: res.status, json };
    });

    for (let step = 0; step < 6; step++) {
      setAiStepIndex(step);
      await new Promise((resolve) => setTimeout(resolve, 220));
    }
    setAiStepIndex(6);

    try {
      const result = await apiPromise;
      if (!result.ok || !result.json?.draft) {
        pushToast({
          type: 'error',
          title: 'AI draft generation failed',
          description: result.json?.error || `HTTP ${result.status}`,
        });
        return;
      }
      const draft: AiDraft = result.json.draft;
      setAiDraftMap((prev) => ({ ...prev, [activeCase.record_id]: draft }));
      setCheckedFindings(draft.findings.map(() => true));
      pushToast({
        type: 'success',
        title: `PersistAI RadAssist ready (${draft.overall_confidence}%)`,
        description: `${draft.severity} severity · ${draft.findings.length} provisional findings`,
      });
    } finally {
      setAiGenerating(false);
    }
  }

  async function applyAiContent(mode: 'findings' | 'impression' | 'full') {
    if (!activeCase || !activeDraft || !canSign) return;

    const selectedLines = activeDraft.findings
      .filter((_, idx) => checkedFindings[idx] ?? true)
      .map((f) => (f.text.endsWith('.') ? f.text : `${f.text}.`))
      .join('\n');

    if (mode === 'findings' || mode === 'full') {
      if (selectedLines) {
        setFindings((prev) =>
          mode === 'full' || !prev.trim()
            ? selectedLines
            : `${prev.trim()}\n${selectedLines}`
        );
      }
    }
    if (mode === 'impression' || mode === 'full') {
      setImpression(activeDraft.impression);
    }
    if (mode === 'full' && activeDraft.critical_flag === 1) {
      setCriticalFlag(true);
    }

    setAiAssistedFlag(true);

    try {
      const res = await fetch('/api/ai/provisional-report', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: activeCase.record_id,
          used_in_report: true,
        }),
      });
      const json = await res.json();
      if (res.ok && json.draft) {
        setAiDraftMap((prev) => ({
          ...prev,
          [activeCase.record_id]: json.draft,
        }));
      }
    } catch {
      // Non-blocking audit update
    }

    pushToast({
      type: 'info',
      title: 'AI content inserted — please review',
      description:
        mode === 'full'
          ? 'Findings, impression, and AI-assisted provenance applied.'
          : mode === 'findings'
            ? 'Selected findings inserted into report.'
            : 'Suggested impression inserted into report.',
    });
  }

  async function handlePacsTransfer(targetTier: 'ACTIVE' | 'ARCHIVE') {
    if (!selected) return;
    const recordId =
      selected.kind === 'pending'
        ? selected.order.record_id
        : selected.report.record_id;
    const acc =
      selected.kind === 'pending'
        ? selected.order.accession_number
        : selected.report.accession_number;

    setTransferring(true);
    try {
      const res = await fetch('/api/pacs/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ record_id: recordId, target_tier: targetTier }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: `Transfer to ${targetTier} failed`,
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Moved ${acc} → ${targetTier}`,
        description: `Verified ${json.transfer?.destInstanceCount ?? ''} DICOM instances.`,
      });
      await loadReports();
    } finally {
      setTransferring(false);
    }
  }

  async function handleExtractFollowUp(reportId: string) {
    setExtractingFollowUp(true);
    try {
      const res = await fetch('/api/follow-ups/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ report_id: reportId }),
      });
      const json = await res.json();
      if (json.offline) {
        pushToast({
          type: 'error',
          title: 'Follow-Up & Close Agent Offline (:8092)',
          description:
            json.error ||
            'Start Project 6 agent on :8092 to run IFFA extraction.',
        });
        return;
      }
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'IFFA extraction failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      const action = json.case_creation_action || json.action;
      const fc: FollowUpCase | undefined = json.case || json.follow_up_case;
      if (action === 'DO_NOT_CREATE_CASE') {
        pushToast({
          type: 'info',
          title: 'No follow-up case created',
          description:
            json.message ||
            'Report contains negation or no actionable follow-up recommendation.',
        });
      } else if (fc) {
        pushToast({
          type: 'success',
          title:
            action === 'LINK_TO_EXISTING_CASE'
              ? `Linked to existing IFFA case ${fc.case_id}`
              : `IFFA Follow-Up Case ${fc.case_id}`,
          description: `${fc.finding} · Score ${Math.round(fc.confidence_score)}/100 (${fc.confidence_band})`,
        });
      } else {
        pushToast({
          type: 'success',
          title: 'Follow-Up (IFFA) extraction complete',
          description: json.message || undefined,
        });
      }
      await loadReports();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'IFFA extraction error',
        description: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setExtractingFollowUp(false);
    }
  }

  function toPrintableModel(rep: RadiologyReportWithContext): PrintableReportModel {
    return {
      report_id: rep.report_id,
      record_id: rep.record_id,
      accession_number: rep.accession_number,
      mrn: rep.mrn,
      patient_name: rep.patient_name,
      date_of_birth: rep.date_of_birth,
      administrative_sex: rep.administrative_sex,
      modality: rep.modality,
      requested_procedure_description: rep.requested_procedure_description,
      clinical_indication: rep.clinical_indication,
      clinical_history: rep.clinical_history,
      technique: rep.technique,
      findings: rep.findings,
      impression: rep.impression,
      critical_finding_flag: rep.critical_finding_flag,
      critical_acknowledged: rep.critical_acknowledged,
      critical_ack_by: rep.critical_ack_by,
      critical_ack_at: rep.critical_ack_at,
      report_status: rep.report_status,
      radiologist_name: rep.radiologist_name,
      radiologist_id: rep.radiologist_id,
      signed_date_time: rep.signed_date_time,
      ai_assisted: rep.ai_assisted,
      distributed_channels: rep.distributed_channels,
      distributed_at: rep.distributed_at,
    };
  }

  async function handleAcknowledgeCritical(reportId: string) {
    setAcknowledging(true);
    try {
      const res = await fetch(
        `/api/reports/${encodeURIComponent(reportId)}/acknowledge`,
        { method: 'POST' }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Acknowledgement failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      const updatedRep: RadiologyReportWithContext = json.report;
      setPrintableReport(toPrintableModel(updatedRep));
      pushToast({
        type: 'success',
        title: `Critical result acknowledged (${updatedRep.accession_number})`,
        description: `Recorded by ${updatedRep.critical_ack_by || currentUser?.full_name}`,
      });
      await loadReports();
    } finally {
      setAcknowledging(false);
    }
  }

  async function handleDistributeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!distributeTarget) return;
    if (selectedChannels.length === 0) {
      pushToast({
        type: 'error',
        title: 'Select at least one channel',
      });
      return;
    }
    setDistributing(true);
    try {
      const res = await fetch(
        `/api/reports/${encodeURIComponent(distributeTarget.report_id)}/distribute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channels: selectedChannels }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Report distribution failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      const updatedRep: RadiologyReportWithContext = json.report;
      if (printableReport?.report_id === updatedRep.report_id) {
        setPrintableReport(toPrintableModel(updatedRep));
      }
      pushToast({
        type: 'success',
        title: `Report distributed (${updatedRep.accession_number})`,
        description: `Channels: ${selectedChannels.join(', ')}${selectedChannels.includes('EMR') ? ' · HL7 ORU^R01 emitted' : ''}`,
      });
      setDistributeTarget(null);
      await loadReports();
    } finally {
      setDistributing(false);
    }
  }

  const aiSteps = activeCase
    ? [
        'Retrieving order, indication and safety context',
        `Loading prior exams for ${activeCase.mrn}`,
        `Selecting ${activeCase.modality} reporting model`,
        'Generating provisional findings',
        'Calibrating confidence scores',
        'Composing AI summary',
      ]
    : [];

  return (
    <>
      <div className="space-y-5 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
              Radiologist Reporting Workstation &amp; AI RadAssist
            </h1>
            <p className="mt-0.5 text-sm text-slate-500">
              Dictate structured reports, generate PersistAI RadAssist provisional
              drafts, acknowledge critical results, and distribute HL7 ORU^R01
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadReports()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Worklist
          </button>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <button
            type="button"
            onClick={() => {
              setQueueTab('ALL');
              setStatusFilter('ALL');
              setCriticalOnly(false);
            }}
            className={`rounded-xl border p-3 text-left transition ${
              queueTab === 'ALL' && statusFilter === 'ALL' && !criticalOnly
                ? 'border-sky-600 bg-sky-50/50'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <p className="text-[11px] font-bold uppercase text-slate-500">
              All Studies
            </p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {counts.totalReports + counts.pendingCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQueueTab('ALL');
              setStatusFilter('Pending');
              setCriticalOnly(false);
            }}
            className={`rounded-xl border p-3 text-left transition ${
              statusFilter === 'Pending'
                ? 'border-sky-600 bg-sky-50/50'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <p className="text-[11px] font-bold uppercase text-sky-700">
              Pending Read
            </p>
            <p className="mt-1 text-xl font-bold text-sky-900">
              {counts.pendingCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQueueTab('ALL');
              setStatusFilter('Preliminary');
              setCriticalOnly(false);
            }}
            className={`rounded-xl border p-3 text-left transition ${
              statusFilter === 'Preliminary'
                ? 'border-amber-500 bg-amber-50/60'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <p className="text-[11px] font-bold uppercase text-amber-700">
              Preliminary
            </p>
            <p className="mt-1 text-xl font-bold text-amber-900">
              {counts.preliminaryCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQueueTab('ALL');
              setStatusFilter('Final');
              setCriticalOnly(false);
            }}
            className={`rounded-xl border p-3 text-left transition ${
              statusFilter === 'Final'
                ? 'border-emerald-600 bg-emerald-50/50'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <p className="text-[11px] font-bold uppercase text-emerald-700">
              Final Signed
            </p>
            <p className="mt-1 text-xl font-bold text-emerald-900">
              {counts.finalCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQueueTab('ALL');
              setStatusFilter('ALL');
              setCriticalOnly((v) => !v);
            }}
            className={`rounded-xl border p-3 text-left transition ${
              criticalOnly
                ? 'border-red-600 bg-red-50'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <p className="text-[11px] font-bold uppercase text-red-700">
              Critical Findings
            </p>
            <p className="mt-1 text-xl font-bold text-red-700">
              {counts.criticalCount}
            </p>
          </button>
        </div>

        {/* Report Distribution & Finalized Filter Tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'All Worklist' },
                { id: 'FINALIZED', label: `Finalized (${counts.finalCount})` },
                {
                  id: 'CRITICAL_UNACK',
                  label: `Critical Unacknowledged (${criticalUnackCount})`,
                },
                {
                  id: 'DISTRIBUTED',
                  label: `Distributed (${distributedCount})`,
                },
              ] as Array<{ id: QueueTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setQueueTab(tab.id);
                  if (tab.id !== 'ALL') {
                    setStatusFilter('ALL');
                    setCriticalOnly(false);
                  }
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  queueTab === tab.id
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-1 flex-wrap items-center gap-2 sm:justify-end">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search accession, report ID, MRN, patient…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
              />
            </div>
            <select
              value={modality}
              onChange={(e) => setModality(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium"
            >
              <option value="ALL">All Modalities</option>
              <option value="CT">CT</option>
              <option value="MR">MR</option>
              <option value="US">US</option>
              <option value="CR">CR</option>
              <option value="DX">DX</option>
              <option value="MG">MG</option>
              <option value="PT">PT</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setQueueTab('ALL');
                setStatusFilter(e.target.value);
              }}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium"
            >
              <option value="ALL">All Report States</option>
              <option value="Pending">Pending Read</option>
              <option value="Draft">Draft</option>
              <option value="Preliminary">Preliminary</option>
              <option value="Final">Final</option>
            </select>
          </div>
        </div>

        {/* 3-Pane Workstation: Queue | Report Editor | PersistAI RadAssist */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Left: Reading Worklist */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm xl:col-span-3">
            <div className="border-b border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-700">
              Reading Queue ({visiblePending.length} pending ·{' '}
              {visibleReports.length} reports)
            </div>
            <div className="max-h-[780px] divide-y divide-slate-100 overflow-y-auto">
              {visiblePending.map((ord) => {
                const active =
                  selected?.kind === 'pending' &&
                  selected.order.record_id === ord.record_id;
                const hasAi = Boolean(aiDraftMap[ord.record_id] || ord.ai_draft);
                return (
                  <div
                    key={`pending-${ord.record_id}`}
                    onClick={() => setSelected({ kind: 'pending', order: ord })}
                    className={`cursor-pointer p-3 transition ${
                      active
                        ? 'border-l-4 border-l-sky-600 bg-sky-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <ModalityBadge modality={ord.modality} />
                        <PriorityBadge priority={ord.priority} />
                        <ReportStatusBadge status="Pending" />
                        {hasAi && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 ring-1 ring-indigo-200">
                            <Bot className="h-2.5 w-2.5" />
                            AI
                          </span>
                        )}
                      </div>
                      <PacsTierBadge
                        tier={ord.pacs_tier}
                        instanceCount={ord.pacs_instance_count}
                      />
                    </div>
                    <p className="mt-1.5 text-xs font-bold text-slate-900">
                      {ord.patient_name}{' '}
                      <span className="font-mono font-normal text-slate-500">
                        ({ord.mrn})
                      </span>
                    </p>
                    <p className="line-clamp-1 text-xs text-slate-700">
                      {ord.requested_procedure_description}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                      ACC: {ord.accession_number}
                    </p>
                    {ord.acquire_check && (
                      <div className="mt-1.5">
                        <AcquireCheckHandoffBadges
                          acquireCheck={ord.acquire_check}
                          compact
                        />
                      </div>
                    )}
                  </div>
                );
              })}

              {visibleReports.map((rep) => {
                const active =
                  selected?.kind === 'report' &&
                  selected.report.report_id === rep.report_id;
                const hasAi = Boolean(aiDraftMap[rep.record_id] || rep.ai_draft);
                return (
                  <div
                    key={rep.report_id}
                    onClick={() => setSelected({ kind: 'report', report: rep })}
                    className={`cursor-pointer p-3 transition ${
                      active
                        ? 'border-l-4 border-l-sky-600 bg-sky-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <ModalityBadge modality={rep.modality} />
                        <PriorityBadge priority={rep.priority} />
                        <ReportStatusBadge
                          status={rep.report_status}
                          critical={rep.critical_finding_flag}
                        />
                        {hasAi && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700 ring-1 ring-indigo-200">
                            <Bot className="h-2.5 w-2.5" />
                            AI
                          </span>
                        )}
                      </div>
                      <PacsTierBadge
                        tier={rep.pacs_tier}
                        instanceCount={rep.pacs_instance_count}
                      />
                    </div>
                    <p className="mt-1.5 text-xs font-bold text-slate-900">
                      {rep.patient_name}{' '}
                      <span className="font-mono font-normal text-slate-500">
                        ({rep.mrn})
                      </span>
                    </p>
                    <p className="line-clamp-1 text-xs text-slate-700">
                      {rep.requested_procedure_description}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
                      <span className="font-mono text-[10px] text-slate-400">
                        {rep.report_id} · {rep.accession_number}
                      </span>
                      <div className="flex items-center gap-1">
                        {rep.critical_finding_flag === 1 && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                              rep.critical_acknowledged
                                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                                : 'bg-rose-100 text-rose-800 ring-1 ring-rose-300'
                            }`}
                          >
                            {rep.critical_acknowledged ? '✓ Ack' : 'Unack'}
                          </span>
                        )}
                        {rep.distributed_channels && (
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[9px] font-bold text-sky-700 ring-1 ring-sky-200">
                            Dist: {rep.distributed_channels}
                          </span>
                        )}
                      </div>
                    </div>
                    {rep.acquire_check && (
                      <div className="mt-1.5">
                        <AcquireCheckHandoffBadges
                          acquireCheck={rep.acquire_check}
                          compact
                        />
                      </div>
                    )}
                    {rep.follow_up_case && (
                      <div className="mt-1.5">
                        <IffaFollowUpBadge
                          followUpCase={rep.follow_up_case}
                          compact
                        />
                      </div>
                    )}
                  </div>
                );
              })}

              {!loading &&
                visiblePending.length === 0 &&
                visibleReports.length === 0 && (
                  <div className="p-8 text-center text-sm text-slate-400">
                    No studies match the selected filters.
                  </div>
                )}
            </div>
          </div>

          {/* Center: Structured Report Editor */}
          <div className="xl:col-span-5">
            {selected && activeCase ? (
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ModalityBadge modality={activeCase.modality} />
                      <span className="font-mono text-xs font-bold text-sky-700">
                        ACC: {activeCase.accession_number}
                      </span>
                      <PacsTierBadge
                        tier={activeCase.pacs_tier}
                        instanceCount={activeCase.pacs_instance_count}
                      />
                      <AllergyBadge allergy={activeCase.allergy_status} />
                      {aiAssistedFlag && (
                        <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-800 ring-1 ring-indigo-200">
                          <Bot className="h-3 w-3" />
                          AI-Assisted
                        </span>
                      )}
                      {activeCase.acquire_check && (
                        <AcquireCheckHandoffBadges
                          acquireCheck={activeCase.acquire_check}
                        />
                      )}
                      {selected.kind === 'report' &&
                        selected.report.follow_up_case && (
                          <IffaFollowUpBadge
                            followUpCase={selected.report.follow_up_case}
                          />
                        )}
                    </div>
                    <h2 className="mt-1.5 text-base font-bold text-slate-900">
                      {activeCase.requested_procedure_description}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {activeCase.patient_name} · MRN: {activeCase.mrn} · DOB:{' '}
                      {formatDate(activeCase.date_of_birth)} (
                      {activeCase.administrative_sex})
                      {selected.kind === 'report' &&
                        selected.report.signed_date_time &&
                        ` · Signed: ${formatDateTime(selected.report.signed_date_time)}`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <ViewerButtons
                      pacsTier={activeCase.pacs_tier}
                      viewerUrls={activeCase.viewer_urls}
                      showExplorer
                      compact
                    />
                    <button
                      type="button"
                      onClick={handleOpenAuditTrail}
                      title={`View audit trail for ${activeCase.record_id}`}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
                    >
                      <FileClock className="h-3 w-3 text-slate-600" />
                      Audit trail
                    </button>
                    {canSign && activeCase.pacs_tier === 'ACTIVE' && (
                      <button
                        type="button"
                        disabled={transferring}
                        onClick={() => void handlePacsTransfer('ARCHIVE')}
                        className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 py-1 text-[11px] font-semibold text-violet-800 hover:bg-violet-100"
                      >
                        <Archive className="h-3 w-3" />
                        Archive
                      </button>
                    )}
                    {canSign && activeCase.pacs_tier === 'ARCHIVE' && (
                      <button
                        type="button"
                        disabled={transferring}
                        onClick={() => void handlePacsTransfer('ACTIVE')}
                        className="inline-flex items-center gap-1 rounded-md border border-cyan-200 bg-cyan-50 px-2 py-1 text-[11px] font-semibold text-cyan-800 hover:bg-cyan-100"
                      >
                        <ArchiveRestore className="h-3 w-3" />
                        Restore
                      </button>
                    )}
                  </div>
                </div>

                {/* Reporting Context Bar: Prior Exams + IFFA Extract Action */}
                <div className="mt-3 flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs">
                  <div className="flex flex-1 flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase text-slate-500">
                      <History className="h-3.5 w-3.5 text-slate-500" />
                      Prior Exams:
                    </span>
                    {priorExams.length === 0 ? (
                      <span className="text-[11px] text-slate-400">
                        None on record
                      </span>
                    ) : (
                      priorExams.map(({ order: priOrd, report: priRep, patient }) => {
                        const priorDicomUrl =
                          priOrd.pacs_tier !== 'NONE'
                            ? priOrd.viewer_urls?.persistentViewerUrl ||
                              priOrd.viewer_urls?.ohifViewerUrl ||
                              null
                            : null;
                        return (
                          <div
                            key={priOrd.record_id}
                            className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] shadow-xs"
                          >
                            <ModalityBadge modality={priOrd.modality} />
                            <span className="max-w-[160px] truncate font-semibold text-slate-800">
                              {priOrd.requested_procedure_description}
                            </span>
                            <span className="font-mono text-[10px] font-bold text-slate-600">
                              ACC: {priOrd.accession_number}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {formatDate(priOrd.order_date_time)}
                            </span>

                            {priRep ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPriorResultModal({
                                    order: priOrd,
                                    report: priRep,
                                    patient,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-100"
                              >
                                <Eye className="h-2.5 w-2.5" />
                                Results
                              </button>
                            ) : (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                                No Report
                              </span>
                            )}

                            {priorDicomUrl ? (
                              <a
                                href={priorDicomUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Tier: ${priOrd.pacs_tier}${priOrd.study_instance_uid ? ` · Study UID: ${priOrd.study_instance_uid}` : ''}`}
                                className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800 hover:bg-indigo-100"
                              >
                                <ExternalLink className="h-2.5 w-2.5" />
                                DICOM
                              </a>
                            ) : (
                              <span
                                title={
                                  priOrd.pacs_tier === 'NONE'
                                    ? 'No DICOM archived in PACS'
                                    : `Tier: ${priOrd.pacs_tier}${priOrd.study_instance_uid ? ` · Study UID: ${priOrd.study_instance_uid}` : ''}`
                                }
                                className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-400"
                              >
                                No DICOM
                              </span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {selected.kind === 'report' && canAckOrDistribute && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={extractingFollowUp}
                        onClick={() =>
                          void handleExtractFollowUp(selected.report.report_id)
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-teal-300 bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                      >
                        {extractingFollowUp ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <ClipboardCheck className="h-3 w-3" />
                        )}
                        {extractingFollowUp
                          ? 'Extracting…'
                          : 'Extract Follow-Up (IFFA)'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Stage 5 -> 4 Addendum Requested Banner */}
                {selected.kind === 'report' &&
                  selected.report.follow_up_case?.addendum_requested === 1 && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        <div>
                          <p className="font-bold uppercase tracking-wide text-amber-900">
                            Addendum Requested (Stage 5 → 4)
                          </p>
                          <p className="mt-0.5 text-[11px] text-amber-900">
                            Follow-up case{' '}
                            <span className="font-mono font-bold">
                              {selected.report.follow_up_case.case_id}
                            </span>{' '}
                            was returned to radiology for clarification/addendum.
                            {selected.report.follow_up_case.addendum_request_note && (
                              <>
                                {' '}
                                Note:{' '}
                                <span className="font-medium">
                                  {selected.report.follow_up_case.addendum_request_note}
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                      </div>
                      <Link
                        href={`/follow-ups?caseId=${encodeURIComponent(selected.report.follow_up_case.case_id)}`}
                        className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        Open IFFA Case →
                      </Link>
                    </div>
                  )}

                {/* Critical Ack / Distribution Status Banner for existing reports */}
                {selected.kind === 'report' &&
                  (selected.report.critical_finding_flag === 1 ||
                    selected.report.distributed_channels) && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2">
                        {selected.report.critical_finding_flag === 1 && (
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-bold ${
                              selected.report.critical_acknowledged
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            <ShieldAlert className="h-3 w-3" />
                            {selected.report.critical_acknowledged
                              ? `Critical Ack by ${selected.report.critical_ack_by || 'Clinician'} (${formatDateTime(selected.report.critical_ack_at)})`
                              : 'Critical Finding — Pending Acknowledgement'}
                          </span>
                        )}
                        {selected.report.distributed_channels && (
                          <span className="inline-flex items-center gap-1 rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-800">
                            <Send className="h-3 w-3" />
                            Distributed: {selected.report.distributed_channels}
                          </span>
                        )}
                      </div>
                      {selected.report.critical_finding_flag === 1 &&
                        !selected.report.critical_acknowledged &&
                        canAckOrDistribute && (
                          <button
                            type="button"
                            disabled={acknowledging}
                            onClick={() =>
                              void handleAcknowledgeCritical(
                                selected.report.report_id
                              )
                            }
                            className="rounded-md bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            Record Critical Ack
                          </button>
                        )}
                    </div>
                  )}

                {/* Stage 5 -> 4 Addendum Requested Banner */}
                {selected.kind === 'report' &&
                  selected.report.follow_up_case?.addendum_requested === 1 && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        <div>
                          <p className="font-bold uppercase tracking-wide text-amber-900">
                            Addendum Requested (Stage 5 → 4)
                          </p>
                          <p className="mt-0.5 text-[11px] text-amber-900">
                            Follow-up case{' '}
                            <span className="font-mono font-bold">
                              {selected.report.follow_up_case.case_id}
                            </span>{' '}
                            was returned to radiology for clarification/addendum.
                            {selected.report.follow_up_case.addendum_request_note && (
                              <>
                                {' '}
                                Note:{' '}
                                <span className="font-medium">
                                  {selected.report.follow_up_case.addendum_request_note}
                                </span>
                              </>
                            )}
                          </p>
                        </div>
                      </div>
                      <Link
                        href={`/follow-ups?caseId=${encodeURIComponent(selected.report.follow_up_case.case_id)}`}
                        className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        Open IFFA Case →
                      </Link>
                    </div>
                  )}

                {!canSign && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    Read-only clinical view ({currentUser?.role}). Report
                    dictation and sign-off are restricted to Radiologists &amp;
                    Admins.
                  </div>
                )}

                {/* Modality Templates */}
                {canSign && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase text-slate-500">
                      <Sparkles className="h-3 w-3 text-sky-600" />
                      Templates:
                    </span>
                    {REPORT_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.label}
                        type="button"
                        onClick={() => {
                          setTechnique(tpl.technique);
                          setFindings(tpl.findings);
                          setImpression(tpl.impression);
                        }}
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                          tpl.modality === activeCase.modality
                            ? 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {tpl.label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Structured Report Fields */}
                <div className="mt-3.5 space-y-3 text-xs">
                  <div>
                    <label className="mb-1 block font-bold uppercase tracking-wider text-slate-600">
                      Clinical History / Indication
                    </label>
                    <textarea
                      rows={2}
                      disabled={!canSign}
                      value={clinicalHistory}
                      onChange={(e) => setClinicalHistory(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 p-2 text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-bold uppercase tracking-wider text-slate-600">
                      Technique
                    </label>
                    <textarea
                      rows={2}
                      disabled={!canSign}
                      value={technique}
                      onChange={(e) => setTechnique(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 p-2 text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-bold uppercase tracking-wider text-slate-600">
                      Findings
                    </label>
                    <textarea
                      rows={5}
                      disabled={!canSign}
                      value={findings}
                      onChange={(e) => setFindings(e.target.value)}
                      placeholder="Dictate systematic radiological findings…"
                      className="w-full rounded-lg border border-slate-300 p-2 text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-bold uppercase tracking-wider text-slate-600">
                      Impression
                    </label>
                    <textarea
                      rows={3}
                      disabled={!canSign}
                      value={impression}
                      onChange={(e) => setImpression(e.target.value)}
                      placeholder="Concise diagnostic impression & recommendations…"
                      className="w-full rounded-lg border border-slate-300 p-2 font-medium text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
                    />
                  </div>

                  <label
                    className={`flex items-center justify-between rounded-xl border p-2.5 ${
                      criticalFlag
                        ? 'border-red-300 bg-red-50 text-red-900'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold">
                      <AlertTriangle
                        className={`h-4 w-4 ${
                          criticalFlag ? 'text-red-600' : 'text-slate-400'
                        }`}
                      />
                      Flag Critical Finding (Immediate Ordering Provider
                      Notification)
                    </span>
                    <input
                      type="checkbox"
                      disabled={!canSign}
                      checked={criticalFlag}
                      onChange={(e) => setCriticalFlag(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-red-600"
                    />
                  </label>
                </div>

                {canSign && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3.5">
                    <span className="text-[11px] text-slate-500">
                      Signing as: <strong>{currentUser?.full_name}</strong> (
                      {currentUser?.provider_or_tech_id || 'RAD-901'})
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void saveReport('Draft')}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Save Draft
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void saveReport('Preliminary')}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-700 disabled:opacity-50"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Preliminary
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void saveReport('Final', false)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Sign Final
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void saveReport('Final', true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-slate-800 disabled:opacity-50"
                      >
                        Sign &amp; Next
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-400">
                Select a pending study or report from the queue to view images
                and dictate.
              </div>
            )}
          </div>

          {/* Right: PersistAI RadAssist Panel */}
          <div className="xl:col-span-4">
            <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-sm sm:p-5">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
                    <Bot className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      PersistAI RadAssist
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      AI Provisional Reporting Agent
                    </p>
                  </div>
                </div>

                {activeCase && canSign && (
                  <button
                    type="button"
                    disabled={aiGenerating}
                    onClick={() => void handleGenerateAi(Boolean(activeDraft))}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {aiGenerating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {activeDraft ? '↻ Regenerate' : '▶ Generate'}
                  </button>
                )}
              </div>

              {/* Clinical Disclaimer Banner */}
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2 text-[11px] leading-relaxed text-amber-950">
                <strong className="font-semibold">Clinical Disclaimer:</strong>{' '}
                {activeDraft?.source === 'external'
                  ? 'Output from configured external AI endpoint.'
                  : 'Simulated provisional agent generated from procedure & clinical indication, not direct DICOM pixel analysis.'}{' '}
                Provisional only — must be verified and edited by the signing
                radiologist.
              </div>

              {!activeCase ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  Select an exam from the reading queue to generate AI
                  provisional findings.
                </div>
              ) : aiGenerating ? (
                <div className="mt-4 space-y-2 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4">
                  <p className="text-xs font-bold text-indigo-900">
                    Analyzing {activeCase.accession_number} ({activeCase.modality})…
                  </p>
                  <div className="space-y-1.5 text-xs">
                    {aiSteps.map((label, idx) => {
                      const done = idx < aiStepIndex;
                      const running = idx === aiStepIndex;
                      return (
                        <div
                          key={label}
                          className={`flex items-center gap-2 ${
                            done
                              ? 'text-emerald-700'
                              : running
                                ? 'font-semibold text-indigo-800'
                                : 'text-slate-400'
                          }`}
                        >
                          {done ? (
                            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          ) : running ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
                          ) : (
                            <Circle className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                          )}
                          <span>{label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : !activeDraft ? (
                <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-8 text-center text-xs text-slate-500">
                  No AI provisional draft generated for{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {activeCase.accession_number}
                  </span>{' '}
                  yet. Click <strong>Generate</strong> to create provisional
                  findings, confidence scores, and summary.
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  {/* Overall Confidence Ring Gauge + Severity */}
                  <div className="flex items-center gap-3.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <ConfidenceRing confidence={activeDraft.overall_confidence} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-slate-900">
                          Overall Confidence
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ring-1 ${severityBadgeClass(activeDraft.severity)}`}
                        >
                          {activeDraft.severity}
                        </span>
                        {activeDraft.critical_flag === 1 && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                            <AlertTriangle className="h-2.5 w-2.5" />
                            Critical
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-slate-500">
                        {activeDraft.model}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        Generated {formatDateTime(activeDraft.created_at)}
                        {activeDraft.used_in_report === 1 &&
                          ' · Applied to report'}
                      </p>
                      {activeDraft.severity_reason && (
                        <p className="mt-1 text-[11px] font-medium text-slate-700">
                          {activeDraft.severity_reason}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Per-Finding Checkboxes + Confidence Bars */}
                  <div>
                    <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Provisional Findings ({activeDraft.findings.length})
                    </h4>
                    <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                      {activeDraft.findings.map((f, idx) => (
                        <label
                          key={`${idx}-${f.text.slice(0, 16)}`}
                          className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-xs transition ${
                            f.type === 'abnormal'
                              ? 'border-amber-200 bg-amber-50/40'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checkedFindings[idx] ?? true}
                            onChange={(e) => {
                              setCheckedFindings((prev) => {
                                const next = [...prev];
                                next[idx] = e.target.checked;
                                return next;
                              });
                            }}
                            className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-slate-800">
                              <span className="mr-1 font-bold">
                                {f.type === 'abnormal' ? '◆' : '▫'}
                              </span>
                              {f.text}
                            </p>
                            <div className="mt-1.5 flex items-center gap-2">
                              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className={`h-full rounded-full ${confidenceBarClass(f.conf)}`}
                                  style={{ width: `${f.conf}%` }}
                                />
                              </div>
                              <span
                                className={`font-mono text-[10px] font-bold ${confidenceTextClass(f.conf)}`}
                              >
                                {f.conf}%
                              </span>
                            </div>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Suggested Impression */}
                  <div>
                    <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Suggested Impression
                    </h4>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs font-medium text-slate-800">
                      {activeDraft.impression}
                    </div>
                  </div>

                  {/* AI Summary */}
                  <div>
                    <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      AI Summary
                    </h4>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-700">
                      {activeDraft.summary}
                    </div>
                    {activeDraft.recommendation && (
                      <p className="mt-1.5 text-[11px] font-medium text-indigo-800">
                        Recommendation: {activeDraft.recommendation}
                      </p>
                    )}
                  </div>

                  {/* 1-Click Insert Action Buttons */}
                  {canSign && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
                      <button
                        type="button"
                        onClick={() => void applyAiContent('findings')}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        Insert Selected Findings
                      </button>
                      <button
                        type="button"
                        onClick={() => void applyAiContent('impression')}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        Insert Impression
                      </button>
                      <button
                        type="button"
                        onClick={() => void applyAiContent('full')}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-indigo-700"
                      >
                        Use Full Draft
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <ToastStack
          toasts={toasts}
          onDismiss={(id) =>
            setToasts((prev) => prev.filter((t) => t.id !== id))
          }
        />
      </div>

      {/* Dedicated Read-Only Prior Exam Results Modal (no Print/Distribute buttons) */}
      {priorResultModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 print:hidden">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-6 py-4 text-white">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <History className="h-4 w-4 text-sky-400" />
                  <h3 className="text-sm font-bold">
                    Prior Exam Results — ACC:{' '}
                    {priorResultModal.order.accession_number}
                  </h3>
                  <ModalityBadge modality={priorResultModal.order.modality} />
                  <ReportStatusBadge
                    status={priorResultModal.report.report_status}
                    critical={priorResultModal.report.critical_finding_flag}
                  />
                </div>
                <p className="mt-0.5 text-xs text-slate-300">
                  {`${priorResultModal.patient.legal_given_name} ${priorResultModal.patient.legal_family_name}`.trim()}{' '}
                  · MRN:{' '}
                  <span className="font-mono font-semibold">
                    {priorResultModal.order.mrn}
                  </span>{' '}
                  · {priorResultModal.order.requested_procedure_description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPriorResultModal(null)}
                className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-6 text-xs text-slate-800">
              <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 sm:grid-cols-3">
                <div>
                  <span className="text-slate-500">Prior ACC#:</span>{' '}
                  <strong className="font-mono text-slate-900">
                    {priorResultModal.order.accession_number}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">MRN:</span>{' '}
                  <strong className="font-mono text-slate-900">
                    {priorResultModal.order.mrn}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Patient:</span>{' '}
                  <strong>
                    {`${priorResultModal.patient.legal_given_name} ${priorResultModal.patient.legal_family_name}`.trim()}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Modality:</span>{' '}
                  <strong>{priorResultModal.order.modality}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Radiologist:</span>{' '}
                  <strong>
                    {priorResultModal.report.radiologist_name || '—'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Signed Date:</span>{' '}
                  <strong>
                    {formatDateTime(priorResultModal.report.signed_date_time)}
                  </strong>
                </div>
                <div className="sm:col-span-3">
                  <span className="text-slate-500">Procedure:</span>{' '}
                  <strong>
                    {priorResultModal.order.requested_procedure_description}
                  </strong>
                </div>
              </div>

              {priorResultModal.report.critical_finding_flag === 1 && (
                <div
                  className={`rounded-lg border p-3 ${
                    priorResultModal.report.critical_acknowledged
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-rose-300 bg-rose-50 text-rose-900'
                  }`}
                >
                  <p className="font-bold uppercase">
                    ⚠ Critical Finding Alert
                  </p>
                  <p className="mt-0.5">
                    {priorResultModal.report.critical_acknowledged
                      ? `Acknowledged by ${priorResultModal.report.critical_ack_by || 'Clinician'} (${formatDateTime(priorResultModal.report.critical_ack_at)}).`
                      : 'Critical finding flagged on prior report (pending acknowledgement).'}
                  </p>
                </div>
              )}

              <div>
                <h4 className="font-bold uppercase tracking-wider text-slate-600">
                  Clinical History
                </h4>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">
                  {priorResultModal.report.clinical_history ||
                    priorResultModal.order.clinical_indication ||
                    '—'}
                </p>
              </div>

              <div>
                <h4 className="font-bold uppercase tracking-wider text-slate-600">
                  Technique
                </h4>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">
                  {priorResultModal.report.technique || '—'}
                </p>
              </div>

              <div>
                <h4 className="font-bold uppercase tracking-wider text-slate-600">
                  Findings
                </h4>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-900">
                  {priorResultModal.report.findings || '—'}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <h4 className="font-bold uppercase tracking-wider text-slate-700">
                  Impression
                </h4>
                <p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-slate-900">
                  {priorResultModal.report.impression || '—'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-6 py-3.5">
              {priorResultModal.order.pacs_tier !== 'NONE' &&
                (priorResultModal.order.viewer_urls?.persistentViewerUrl ||
                  priorResultModal.order.viewer_urls?.ohifViewerUrl) && (
                  <a
                    href={
                      priorResultModal.order.viewer_urls.persistentViewerUrl ||
                      priorResultModal.order.viewer_urls.ohifViewerUrl ||
                      '#'
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mr-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Prior DICOM
                  </a>
                )}
              <button
                type="button"
                onClick={() => setPriorResultModal(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Formatted Radiology Report Modal */}
      {printableReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 print:static print:inset-auto print:block print:bg-white print:p-0">
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl print:max-h-none print:max-w-none print:overflow-visible print:rounded-none print:shadow-none">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-6 py-3.5 text-white print:hidden">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-sky-400" />
                <h3 className="text-sm font-bold">
                  Diagnostic Radiology Report — {printableReport.accession_number}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPrintableReport(null)}
                className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-6 text-xs text-slate-800 print:p-4">
              <div className="flex items-start justify-between border-b-2 border-slate-800 pb-3">
                <div>
                  <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
                    PersistRIS — Department of Radiology
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Official Clinical Diagnostic Imaging Report
                  </p>
                </div>
                <div className="text-right font-mono text-[11px]">
                  <p className="font-bold text-slate-900">
                    Report ID: {printableReport.report_id}
                  </p>
                  <p className="text-slate-600">
                    Status: {printableReport.report_status}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3.5 sm:grid-cols-3">
                <div>
                  <span className="font-semibold text-slate-500">Patient:</span>{' '}
                  <strong className="text-slate-900">
                    {printableReport.patient_name}
                  </strong>
                </div>
                <div>
                  <span className="font-semibold text-slate-500">MRN:</span>{' '}
                  <span className="font-mono font-bold">
                    {printableReport.mrn}
                  </span>
                </div>
                <div>
                  <span className="font-semibold text-slate-500">DOB / Sex:</span>{' '}
                  {formatDate(printableReport.date_of_birth)} /{' '}
                  {printableReport.administrative_sex || '—'}
                </div>
                <div>
                  <span className="font-semibold text-slate-500">Accession:</span>{' '}
                  <span className="font-mono font-bold">
                    {printableReport.accession_number}
                  </span>
                </div>
                <div className="sm:col-span-2">
                  <span className="font-semibold text-slate-500">Procedure:</span>{' '}
                  <strong>
                    [{printableReport.modality}]{' '}
                    {printableReport.requested_procedure_description}
                  </strong>
                </div>
              </div>

              <div>
                <h4 className="font-bold uppercase tracking-wider text-slate-600">
                  Clinical History / Indication
                </h4>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">
                  {printableReport.clinical_history ||
                    printableReport.clinical_indication ||
                    '—'}
                </p>
              </div>

              <div>
                <h4 className="font-bold uppercase tracking-wider text-slate-600">
                  Technique
                </h4>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">
                  {printableReport.technique || '—'}
                </p>
              </div>

              <div>
                <h4 className="font-bold uppercase tracking-wider text-slate-600">
                  Findings
                </h4>
                <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-900">
                  {printableReport.findings || '—'}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <h4 className="font-bold uppercase tracking-wider text-slate-700">
                  Impression
                </h4>
                <p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-slate-900">
                  {printableReport.impression || '—'}
                </p>
              </div>

              {printableReport.critical_finding_flag === 1 && (
                <div
                  className={`rounded-lg border p-3 ${
                    printableReport.critical_acknowledged
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-rose-300 bg-rose-50 text-rose-900'
                  }`}
                >
                  <p className="font-bold uppercase">
                    ⚠ CRITICAL RESULT NOTIFICATION
                  </p>
                  <p className="mt-0.5">
                    {printableReport.critical_acknowledged
                      ? `Acknowledged by ${printableReport.critical_ack_by || 'Clinician'} on ${formatDateTime(printableReport.critical_ack_at)}.`
                      : 'Pending ordering/referring provider acknowledgement.'}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-[11px] text-slate-600">
                <p className="italic">
                  Electronically signed by{' '}
                  <strong>
                    {printableReport.radiologist_name || 'Attending Radiologist'}
                  </strong>{' '}
                  ({printableReport.radiologist_id || 'RAD-901'})
                  {printableReport.signed_date_time
                    ? ` on ${formatDateTime(printableReport.signed_date_time)}`
                    : ''}
                  {printableReport.ai_assisted === 1
                    ? ' · AI-assisted draft reviewed by radiologist'
                    : ''}
                </p>
                {printableReport.distributed_channels && (
                  <p className="font-medium text-sky-800">
                    Distributed via: {printableReport.distributed_channels} (
                    {formatDateTime(printableReport.distributed_at)})
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-6 py-3.5 print:hidden">
              {printableReport.critical_finding_flag === 1 &&
                !printableReport.critical_acknowledged &&
                canAckOrDistribute && (
                  <button
                    type="button"
                    disabled={acknowledging}
                    onClick={() =>
                      void handleAcknowledgeCritical(printableReport.report_id)
                    }
                    className="mr-auto inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {acknowledging
                      ? 'Recording…'
                      : 'Record Critical Acknowledgement'}
                  </button>
                )}
              {canAckOrDistribute && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedChannels(['Portal', 'EMR']);
                    setDistributeTarget(printableReport);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3.5 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                >
                  <Send className="h-3.5 w-3.5" />
                  Distribute
                </button>
              )}
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Printer className="h-3.5 w-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={() => setPrintableReport(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Distribute Report Modal */}
      {distributeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 print:hidden">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Distribute Report — {distributeTarget.accession_number}
                </h3>
                <p className="text-xs text-slate-500">
                  {distributeTarget.patient_name} ·{' '}
                  {distributeTarget.requested_procedure_description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDistributeTarget(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleDistributeSubmit} className="space-y-3 text-xs">
              <p className="font-bold uppercase tracking-wider text-slate-600">
                Select Distribution Channels
              </p>
              <div className="space-y-2">
                {DISTRIBUTE_CHANNEL_OPTIONS.map((ch) => {
                  const checked = selectedChannels.includes(ch.id);
                  return (
                    <label
                      key={ch.id}
                      className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2.5 transition ${
                        checked
                          ? 'border-sky-300 bg-sky-50/70 text-sky-950'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="font-medium">{ch.label}</span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedChannels((prev) =>
                              Array.from(new Set([...prev, ch.id]))
                            );
                          } else {
                            setSelectedChannels((prev) =>
                              prev.filter((id) => id !== ch.id)
                            );
                          }
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-sky-600"
                      />
                    </label>
                  );
                })}
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => setDistributeTarget(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={distributing || selectedChannels.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {distributing ? 'Sending…' : 'Send Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Trail Modal */}
      {auditTrailOpen && activeCase && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 print:hidden">
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-6 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <FileClock className="h-4 w-4 text-sky-700" />
                  <h3 className="text-base font-bold text-slate-900">
                    Audit Trail — {activeCase.accession_number}
                  </h3>
                  <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                    {auditTrailLoading
                      ? 'Loading…'
                      : `${auditTrailLogs.length} event${auditTrailLogs.length === 1 ? '' : 's'}`}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {activeCase.patient_name} · MRN: {activeCase.mrn} · Record ID:{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {activeCase.record_id}
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={auditTrailLoading}
                  onClick={() => void fetchAuditTrail(activeCase)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${auditTrailLoading ? 'animate-spin' : ''}`}
                  />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={() => setAuditTrailOpen(false)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="border-b border-slate-100 bg-white px-6 py-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={auditTrailSearch}
                  onChange={(e) => setAuditTrailSearch(e.target.value)}
                  placeholder="Filter this record's events by event type, actor, tier, or details…"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto">
              {auditTrailLoading ? (
                <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                  Loading audit logs for {activeCase.record_id}…
                </div>
              ) : auditTrailError ? (
                <div className="m-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                  {auditTrailError}
                </div>
              ) : filteredAuditLogs.length === 0 ? (
                <div className="px-6 py-16 text-center text-xs text-slate-500">
                  {auditTrailLogs.length === 0
                    ? `No audit logs recorded yet for ${activeCase.record_id}.`
                    : 'No audit log events match your filter.'}
                </div>
              ) : (
                <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">ID</th>
                      <th className="px-4 py-2.5">Event Type</th>
                      <th className="px-4 py-2.5">Actor</th>
                      <th className="px-4 py-2.5">Tier</th>
                      <th className="px-4 py-2.5">Details</th>
                      <th className="px-4 py-2.5">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredAuditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-400">
                          #{log.id}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5">
                          <span className="inline-flex rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800">
                            {log.event_type}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-medium text-slate-800">
                          {log.actor_username || 'system'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-600">
                          {log.source_tier || log.target_tier
                            ? `${log.source_tier || '—'} → ${log.target_tier || '—'}`
                            : '—'}
                        </td>
                        <td className="max-w-md px-4 py-2.5 text-slate-700">
                          {log.details || '—'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-slate-500">
                          {formatDateTime(log.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3">
              <p className="text-[11px] text-slate-500">
                Showing {filteredAuditLogs.length} of {auditTrailLogs.length} audit
                event{auditTrailLogs.length === 1 ? '' : 's'} for{' '}
                <span className="font-mono font-semibold text-slate-700">
                  {activeCase.record_id}
                </span>
              </p>
              <button
                type="button"
                onClick={() => setAuditTrailOpen(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
