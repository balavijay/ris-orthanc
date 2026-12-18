'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  BellRing,
  Bot,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock,
  FileWarning,
  Filter,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Stethoscope,
  X,
  XCircle,
} from 'lucide-react';
import { ModalityBadge, formatDate, formatDateTime } from '@/components/ClinicalBadges';
import { SortableHeader } from '@/components/SortableHeader';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import {
  compareSortValues,
  toTimestamp,
  useTableSort,
  type SortValue,
} from '@/lib/table-sort';
import type {
  AiScheduleAuditTraceEntry,
  FollowUpAgentHealth,
  FollowUpCase,
  FollowUpComponentScores,
  FollowUpConfidenceBand,
  FollowUpDecisionAction,
  FollowUpKpis,
  FollowUpListResponse,
  FollowUpOutcome,
  FollowUpSignalOverrides,
  FollowUpStatus,
  SessionUser,
} from '@/lib/types';

const OUTCOME_OPTIONS: FollowUpOutcome[] = [
  'Plan next visit',
  'Return to radiology',
  'Escalate',
  'No further action',
];

const REJECTION_REASON_CODES = [
  { value: 'CLINICALLY_NOT_INDICATED', label: 'Clinically Not Indicated' },
  { value: 'DUPLICATE_CASE', label: 'Duplicate Follow-Up Case' },
  { value: 'INCORRECT_EXTRACTION', label: 'Incorrect NLP Extraction' },
  { value: 'PATIENT_DECLINED', label: 'Patient Declined Follow-Up' },
  { value: 'ALREADY_ADDRESSED', label: 'Already Addressed in Prior Care' },
  { value: 'OTHER', label: 'Other (See Notes)' },
];

const ESCALATION_REASON_CODES = [
  { value: 'LOW_CONFIDENCE', label: 'Low Confidence Band (<75)' },
  { value: 'HARD_STOP_TRIGGERED', label: 'Hard-Stop Gate Triggered' },
  { value: 'IDENTITY_CONFLICT', label: 'Patient / Study Identity Conflict' },
  { value: 'CLINICAL_AMBIGUITY', label: 'Clinical / Guideline Ambiguity' },
  { value: 'IMAGE_QUALITY_FAILURE', label: 'Image Quality Failure' },
  { value: 'OVERDUE_UNRESOLVED', label: 'Overdue Follow-Up Unresolved' },
  { value: 'OTHER', label: 'Other Clinical Escalation' },
];

const TARGET_REVIEW_ROLES = [
  { value: 'RADIOLOGIST', label: 'Radiologist' },
  { value: 'DOCTOR', label: 'Ordering / Referring Doctor' },
  { value: 'QUALITY_LEAD', label: 'Department Quality Lead' },
];

const CLOSURE_REASONS = [
  'Deceased',
  'Moved',
  'Declined',
  'Care transferred',
] as const;

const COMPONENT_META: Array<{
  key: keyof FollowUpComponentScores;
  label: string;
  weight: string;
}> = [
  { key: 'model_confidence', label: 'Model Confidence', weight: '30%' },
  { key: 'evidence_quality', label: 'Evidence Quality', weight: '20%' },
  { key: 'image_quality', label: 'Image Quality', weight: '15%' },
  { key: 'metadata_completeness', label: 'Metadata Completeness', weight: '10%' },
  { key: 'image_report_agreement', label: 'Image-Report Agreement', weight: '10%' },
  { key: 'rule_applicability', label: 'Rule Applicability', weight: '10%' },
  { key: 'identity_integrity', label: 'Identity Integrity', weight: '5%' },
];

const EMPTY_KPIS: FollowUpKpis = {
  total_cases: 0,
  open_pending_review: 0,
  scheduled_count: 0,
  awaiting_radiology_count: 0,
  escalated_count: 0,
  completed_count: 0,
  closed_count: 0,
  band_counts: { HIGH: 0, MEDIUM: 0, LOW: 0, VERY_LOW: 0 },
  hard_stop_count: 0,
  blocked_approval_count: 0,
  overdue_count: 0,
  on_time_rate_pct: 100,
  override_rate_pct: 0,
  avg_review_duration_ms: null,
};

function resolveBandColor(
  band: string | null | undefined,
  uiColor?: string | null
): 'GREEN' | 'AMBER' | 'ORANGE' | 'RED' {
  const c = (uiColor || '').toUpperCase();
  if (c === 'GREEN' || c === 'AMBER' || c === 'ORANGE' || c === 'RED') {
    return c;
  }
  const b = (band || '').toUpperCase();
  if (b === 'HIGH') return 'GREEN';
  if (b === 'MEDIUM') return 'AMBER';
  if (b === 'LOW') return 'ORANGE';
  return 'RED';
}

function bandStrokeHex(color: 'GREEN' | 'AMBER' | 'ORANGE' | 'RED'): string {
  if (color === 'GREEN') return '#10b981';
  if (color === 'AMBER') return '#f59e0b';
  if (color === 'ORANGE') return '#f97316';
  return '#f43f5e';
}

function bandBadgeClasses(color: 'GREEN' | 'AMBER' | 'ORANGE' | 'RED'): string {
  if (color === 'GREEN') {
    return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-300';
  }
  if (color === 'AMBER') {
    return 'bg-amber-50 text-amber-900 ring-1 ring-amber-300';
  }
  if (color === 'ORANGE') {
    return 'bg-orange-50 text-orange-900 ring-1 ring-orange-300';
  }
  return 'bg-rose-100 text-rose-900 ring-1 ring-rose-300';
}

function componentBarClass(score: number): string {
  if (score >= 90) return 'bg-emerald-500';
  if (score >= 75) return 'bg-amber-500';
  if (score >= 50) return 'bg-orange-500';
  return 'bg-rose-500';
}

function statusBadgeClasses(status: string): string {
  switch (status) {
    case 'open':
      return 'bg-sky-50 text-sky-800 ring-1 ring-sky-200';
    case 'scheduled':
      return 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200';
    case 'awaiting_radiology':
      return 'bg-amber-50 text-amber-900 ring-1 ring-amber-300';
    case 'escalated':
      return 'bg-rose-100 text-rose-900 ring-1 ring-rose-300';
    case 'completed':
      return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-300';
    case 'closed':
      return 'bg-slate-100 text-slate-700 ring-1 ring-slate-300';
    default:
      return 'bg-slate-100 text-slate-700 ring-1 ring-slate-200';
  }
}

function formatAuditEntry(entry: string | AiScheduleAuditTraceEntry): string {
  if (typeof entry === 'string') return entry;
  const prefix = [entry.node || entry.agent, entry.action]
    .filter(Boolean)
    .join(' · ');
  const body = entry.summary || entry.details || '';
  const ts = entry.timestamp ? ` (${entry.timestamp})` : '';
  if (prefix && body) return `${prefix}: ${body}${ts}`;
  if (prefix || body) return `${prefix || body}${ts}`;
  return JSON.stringify(entry);
}

function ConfidenceScoreRing({
  score,
  band,
  uiColor,
  size = 'md',
}: {
  score: number;
  band?: string | null;
  uiColor?: string | null;
  size?: 'sm' | 'md';
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const color = resolveBandColor(band, uiColor);
  const stroke = bandStrokeHex(color);
  const px = size === 'sm' ? 44 : 68;
  const radius = size === 'sm' ? 17 : 27;
  const strokeWidth = size === 'sm' ? 4 : 6;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  const textColor =
    color === 'GREEN'
      ? 'text-emerald-700'
      : color === 'AMBER'
        ? 'text-amber-800'
        : color === 'ORANGE'
          ? 'text-orange-800'
          : 'text-rose-800';

  return (
    <div
      className="relative flex shrink-0 items-center justify-center"
      style={{ width: px, height: px }}
    >
      <svg
        className="-rotate-90"
        width={px}
        height={px}
        viewBox={`0 0 ${px} ${px}`}
      >
        <circle
          cx={px / 2}
          cy={px / 2}
          r={radius}
          fill="none"
          stroke="#e2e8f0"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={px / 2}
          cy={px / 2}
          r={radius}
          fill="none"
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-500"
        />
      </svg>
      <span
        className={`absolute font-extrabold ${
          size === 'sm' ? 'text-[11px]' : 'text-sm'
        } ${textColor}`}
      >
        {clamped}
      </span>
    </div>
  );
}

type FollowUpSortKey =
  | 'case_id'
  | 'finding'
  | 'confidence'
  | 'outcome'
  | 'lifecycle'
  | 'action';

const FOLLOWUP_ACCESSORS: Record<
  FollowUpSortKey,
  (c: FollowUpCase) => SortValue
> = {
  case_id: (c) => `${c.case_id} ${c.patient_name || c.mrn}`,
  finding: (c) => c.finding,
  confidence: (c) => c.confidence_score,
  outcome: (c) => c.final_outcome || c.suggested_outcome || '',
  lifecycle: (c) =>
    `${c.overdue ? '0' : '1'}-${c.due_date || '9999-12-31'}-${c.status}`,
  action: (c) => toTimestamp(c.updated_at),
};

const FOLLOWUP_DESC_FIRST_KEYS: readonly FollowUpSortKey[] = [
  'confidence',
  'action',
];

function defaultFollowUpComparator(a: FollowUpCase, b: FollowUpCase): number {
  if (a.overdue !== b.overdue) return b.overdue - a.overdue;
  return (
    compareSortValues(
      toTimestamp(b.updated_at),
      toTimestamp(a.updated_at),
      'asc'
    ) || compareSortValues(a.case_id, b.case_id, 'asc')
  );
}

function buildDefaultSignals(c: FollowUpCase | null): FollowUpSignalOverrides {
  const scores = c?.component_scores;
  const hardIds = new Set((c?.hard_stops_triggered || []).map((h) => h.id));
  const penIds = new Set((c?.penalties_applied || []).map((p) => p.id));
  return {
    raw_probability:
      scores && scores.model_confidence >= 95
        ? 0.92
        : scores && scores.model_confidence >= 80
          ? 0.82
          : 0.7,
    no_key_image: scores ? scores.evidence_quality < 100 && scores.evidence_quality >= 70 : false,
    source_instance_unavailable: hardIds.has('SOURCE_EVIDENCE_MISSING'),
    severe_motion_or_artifact:
      hardIds.has('CRITICAL_IMAGE_QUALITY_FAILURE') ||
      (scores ? scores.image_quality <= 50 : false),
    report_explicitly_conflicts_with_ai: penIds.has('REPORT_CONTRADICTION'),
    unsupported_finding_type: hardIds.has('UNSUPPORTED_FINDING'),
    identifier_mismatch_or_patient_conflict: hardIds.has('PATIENT_IDENTITY_CONFLICT'),
    ood_flag: penIds.has('OUT_OF_DISTRIBUTION'),
    model_version_status: hardIds.has('INVALID_MODEL_VERSION')
      ? 'RETIRED'
      : 'ACTIVE',
  };
}

export default function FollowUpsPage() {
  const [cases, setCases] = useState<FollowUpCase[]>([]);
  const [health, setHealth] = useState<FollowUpAgentHealth | null>(null);
  const [kpis, setKpis] = useState<FollowUpKpis>(EMPTY_KPIS);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  // Filters & Toolbar Controls
  const [bandFilter, setBandFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [overdueOnly, setOverdueOnly] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [asOfDate, setAsOfDate] = useState<string>('');

  // Toolbar Actions Loading
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [sweepingOverdue, setSweepingOverdue] = useState(false);

  // Review Modal State
  const [activeCase, setActiveCase] = useState<FollowUpCase | null>(null);
  const modalOpenedAtRef = useRef<number | null>(null);
  const pendingCaseIdRef = useRef<string | null>(null);

  // Evidence / Rescore / Decision / Coordinator states
  const [markingEvidence, setMarkingEvidence] = useState(false);
  const [rescoreOpen, setRescoreOpen] = useState(false);
  const [rescoring, setRescoring] = useState(false);
  const [signals, setSignals] = useState<FollowUpSignalOverrides>({});

  const [selectedOutcome, setSelectedOutcome] =
    useState<FollowUpOutcome>('Plan next visit');
  const [outcomeChangeReason, setOutcomeChangeReason] = useState('');
  const [decisionReason, setDecisionReason] = useState('');
  const [rejectionReasonCode, setRejectionReasonCode] = useState(
    'CLINICALLY_NOT_INDICATED'
  );
  const [escalationReasonCode, setEscalationReasonCode] = useState(
    'CLINICAL_AMBIGUITY'
  );
  const [targetReviewRole, setTargetReviewRole] = useState('RADIOLOGIST');
  const [reconciliationNote, setReconciliationNote] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState<
    FollowUpDecisionAction | null
  >(null);

  const [sendingReminder, setSendingReminder] = useState(false);
  const [schedulingFollowUp, setSchedulingFollowUp] = useState(false);
  const [closureReason, setClosureReason] = useState<string>('Declined');
  const [closingCase, setClosingCase] = useState(false);
  const [auditTraceOpen, setAuditTraceOpen] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const cid = params.get('caseId');
    if (cid) pendingCaseIdRef.current = cid;
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) setCurrentUser(d.user);
      })
      .catch(() => {});
  }, []);

  const syncModalFromCase = useCallback((c: FollowUpCase) => {
    setActiveCase(c);
    setSignals(buildDefaultSignals(c));
    const initialOutcome = (c.final_outcome ||
      c.suggested_outcome ||
      'Plan next visit') as FollowUpOutcome;
    setSelectedOutcome(
      OUTCOME_OPTIONS.includes(initialOutcome)
        ? initialOutcome
        : 'Plan next visit'
    );
    setOutcomeChangeReason(c.outcome_change_reason || '');
    setDecisionReason(c.decision_reason || '');
    setReconciliationNote('');
    setAuditTraceOpen(false);
    modalOpenedAtRef.current = Date.now();
  }, []);

  const loadFollowUps = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (bandFilter !== 'ALL') qs.set('band', bandFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (overdueOnly) qs.set('overdue', 'true');
      if (search.trim()) qs.set('search', search.trim());

      const res = await fetch(`/api/follow-ups?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as FollowUpListResponse & {
        error?: string;
      };
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to load follow-up cases',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }

      const list = json.cases || [];
      setCases(list);
      if (json.health) setHealth(json.health);
      if (json.kpis) setKpis(json.kpis);

      // Update active modal case if currently open
      setActiveCase((prev) => {
        if (!prev) return null;
        const updated = list.find((c) => c.case_id === prev.case_id);
        return updated || prev;
      });

      // Auto-open caseId from URL query on initial load
      if (pendingCaseIdRef.current) {
        const target = list.find((c) => c.case_id === pendingCaseIdRef.current);
        if (target) {
          syncModalFromCase(target);
          pendingCaseIdRef.current = null;
        }
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Network error loading follow-ups',
        description: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setLoading(false);
    }
  }, [bandFilter, statusFilter, overdueOnly, search, pushToast, syncModalFromCase]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadFollowUps();
    }, 180);
    return () => clearTimeout(t);
  }, [loadFollowUps]);

  const {
    sortedRows: sortedCases,
    sortKey,
    sortDirection,
    onSort,
  } = useTableSort(cases, {
    accessors: FOLLOWUP_ACCESSORS,
    initialKey: null,
    defaultComparator: defaultFollowUpComparator,
    descFirstKeys: FOLLOWUP_DESC_FIRST_KEYS,
  });

  async function handleDemoSeed() {
    setSeedingDemo(true);
    try {
      const res = await fetch('/api/follow-ups/demo-seed', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to load demo cases',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: 'success',
        title: 'IFFA Demo Scenarios Loaded',
        description:
          json.message ||
          `Seeded ${json.seeded?.seededCases ?? json.cases?.length ?? 6} follow-up scenarios across all confidence bands (plus negation report ${json.seeded?.seededNegationReportId || ''}).`,
      });
      await loadFollowUps();
    } finally {
      setSeedingDemo(false);
    }
  }

  async function handleOverdueSweep() {
    setSweepingOverdue(true);
    try {
      const res = await fetch('/api/follow-ups/overdue-sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          asOfDate.trim() ? { as_of_date: asOfDate.trim() } : {}
        ),
      });
      const json = await res.json();
      if (json.offline) {
        pushToast({
          type: 'error',
          title: 'Follow-Up & Close Agent Offline (:8092)',
          description:
            json.error ||
            'Start Project 6 agent on :8092 to run Overdue Sweep.',
        });
        return;
      }
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Overdue sweep failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      pushToast({
        type: json.escalated_count > 0 ? 'info' : 'success',
        title: 'Overdue Sweep Complete',
        description:
          json.message ||
          `Evaluated ${json.total_evaluated ?? json.evaluated_count ?? 0} cases · ${json.overdue_count ?? 0} overdue · ${json.escalated_count ?? 0} escalated.`,
      });
      await loadFollowUps();
    } finally {
      setSweepingOverdue(false);
    }
  }

  async function handleMarkEvidenceReviewed() {
    if (!activeCase) return;
    setMarkingEvidence(true);
    try {
      const res = await fetch(
        `/api/follow-ups/${encodeURIComponent(activeCase.case_id)}/evidence`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reviewed: true }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Could not record evidence review',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      if (json.case) {
        setActiveCase(json.case as FollowUpCase);
      }
      pushToast({
        type: 'success',
        title: 'Source evidence review recorded',
        description: `Case ${activeCase.case_id} marked reviewed by ${currentUser?.full_name || 'reviewer'}.`,
      });
      await loadFollowUps();
    } finally {
      setMarkingEvidence(false);
    }
  }

  async function handleRescore() {
    if (!activeCase) return;
    setRescoring(true);
    try {
      const res = await fetch(
        `/api/follow-ups/${encodeURIComponent(activeCase.case_id)}/rescore`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signal_overrides: signals }),
        }
      );
      const json = await res.json();
      if (json.offline) {
        pushToast({
          type: 'error',
          title: 'Follow-Up & Close Agent Offline (:8092)',
          description:
            json.error || 'Start Project 6 agent on :8092 to re-score.',
        });
        return;
      }
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Re-score failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      if (json.case) {
        const updated = json.case as FollowUpCase;
        setActiveCase(updated);
        pushToast({
          type: 'success',
          title: `Re-scored: ${Math.round(updated.confidence_score)}/100 (${updated.confidence_band})`,
          description: `v${updated.row_version} · Action: ${updated.recommended_workflow_action} · Approval ${updated.approval_enabled === 1 ? 'Enabled' : 'Blocked'}`,
        });
      }
      await loadFollowUps();
    } finally {
      setRescoring(false);
    }
  }

  async function handleDecision(action: FollowUpDecisionAction) {
    if (!activeCase) return;
    const outcomeChanged =
      Boolean(activeCase.suggested_outcome) &&
      selectedOutcome !== activeCase.suggested_outcome;

    if (outcomeChanged && !outcomeChangeReason.trim()) {
      pushToast({
        type: 'error',
        title: 'Outcome change reason required',
        description: `Explain why outcome changed from "${activeCase.suggested_outcome}" to "${selectedOutcome}".`,
      });
      return;
    }

    if (action === 'clinical_resolve' && !reconciliationNote.trim()) {
      pushToast({
        type: 'error',
        title: 'Reconciliation note required',
        description:
          'Clinical resolution requires documenting hard-stop / clinical reconciliation.',
      });
      return;
    }

    setSubmittingDecision(action);
    try {
      const reviewDurationMs = modalOpenedAtRef.current
        ? Math.max(500, Date.now() - modalOpenedAtRef.current)
        : undefined;

      const payload: Record<string, unknown> = {
        action,
        expected_row_version: activeCase.row_version,
        final_outcome: selectedOutcome,
        outcome_change_reason: outcomeChangeReason.trim() || undefined,
        decision_reason:
          action === 'clinical_resolve'
            ? reconciliationNote.trim()
            : decisionReason.trim() ||
              `Confirmed ${selectedOutcome} after source evidence review`,
        review_duration_ms: reviewDurationMs,
      };

      if (action === 'reject') {
        payload.rejection_reason_code = rejectionReasonCode;
      }
      if (action === 'escalate') {
        payload.escalation_reason_code = escalationReasonCode;
        payload.target_review_role = targetReviewRole;
      }
      if (action === 'clinical_resolve') {
        payload.clinical_resolution_note = reconciliationNote.trim();
      }
      if (selectedOutcome === 'Return to radiology') {
        payload.decision_reason =
          decisionReason.trim() ||
          outcomeChangeReason.trim() ||
          'Addendum requested by Follow-Up & Close Orchestrator';
      }

      const res = await fetch(
        `/api/follow-ups/${encodeURIComponent(activeCase.case_id)}/decision`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title:
            res.status === 409
              ? 'Version Conflict (409) — Reloaded Case'
              : res.status === 403
                ? 'Decision Blocked (403)'
                : res.status === 422
                  ? 'Validation Gate Failed (422)'
                  : 'Decision Failed',
          description: json.error || `HTTP ${res.status}`,
        });
        await loadFollowUps();
        return;
      }

      const updated = json.case as FollowUpCase | undefined;
      if (updated) {
        syncModalFromCase(updated);
      }
      const handoff = json.handoff as
        | {
            follow_up_order_id?: string;
            follow_up_accession_number?: string;
            proposal_saved?: boolean;
            proposed_date?: string | null;
            proposed_time?: string | null;
            proposed_room?: string | null;
            confidence_score?: number | null;
            project4_offline?: boolean;
            project4_timed_out?: boolean;
            project4_error?: string | null;
          }
        | null
        | undefined;
      if (handoff) {
        if (handoff.proposal_saved && handoff.proposed_date) {
          pushToast({
            type: 'success',
            title: `Decision recorded · Follow-Up Order ${handoff.follow_up_accession_number || ''}`,
            description: `AI Proposed: ${handoff.proposed_date} ${handoff.proposed_time || ''} · ${handoff.proposed_room || 'Room TBD'}${handoff.confidence_score != null ? ` · ${Math.round(handoff.confidence_score)}%` : ''}`,
          });
        } else if (handoff.project4_offline || handoff.project4_timed_out) {
          pushToast({
            type: 'info',
            title: `Follow-up order ${handoff.follow_up_accession_number || handoff.follow_up_order_id || ''} created`,
            description:
              'Follow-up order created; Project 4 offline — click AI Schedule Follow-Up to retry.',
          });
        } else {
          pushToast({
            type: 'success',
            title: `Decision recorded (${action.toUpperCase()})`,
            description: updated
              ? `Status: ${updated.status} · Outcome: ${updated.final_outcome || '—'}${updated.follow_up_accession_number ? ` · Follow-Up Order ${updated.follow_up_accession_number}` : ''}`
              : undefined,
          });
        }
      } else {
        pushToast({
          type: 'success',
          title: `Decision recorded (${action.toUpperCase()})`,
          description: updated
            ? `Status: ${updated.status} · Outcome: ${updated.final_outcome || '—'}${updated.follow_up_accession_number ? ` · Follow-Up Order ${updated.follow_up_accession_number}` : ''}`
            : undefined,
        });
      }
      await loadFollowUps();
    } finally {
      setSubmittingDecision(null);
    }
  }

  async function handleRetryAiSchedule() {
    if (!activeCase) return;
    setSchedulingFollowUp(true);
    try {
      const res = await fetch(
        `/api/follow-ups/${encodeURIComponent(activeCase.case_id)}/ai-schedule`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }
      );
      const json = await res.json();
      if (json.case) {
        setActiveCase(json.case as FollowUpCase);
      }
      const handoff = json.handoff as
        | {
            proposal_saved?: boolean;
            proposed_date?: string | null;
            proposed_time?: string | null;
            proposed_room?: string | null;
            confidence_score?: number | null;
            project4_offline?: boolean;
            project4_timed_out?: boolean;
          }
        | undefined;
      if (!res.ok) {
        pushToast({
          type: 'error',
          title:
            res.status === 503 || handoff?.project4_offline || handoff?.project4_timed_out
              ? 'Project 4 Order & Access Agent Offline (:8090)'
              : 'AI Follow-Up Scheduling Failed',
          description:
            json.error ||
            'Follow-up order created; Project 4 offline — click AI Schedule Follow-Up to retry.',
        });
        await loadFollowUps();
        return;
      }
      pushToast({
        type: 'success',
        title: 'AI Follow-Up Slot Proposed (Project 4)',
        description: handoff?.proposed_date
          ? `AI Proposed: ${handoff.proposed_date} ${handoff.proposed_time || ''} · ${handoff.proposed_room || ''}${handoff.confidence_score != null ? ` · ${Math.round(handoff.confidence_score)}%` : ''}`
          : 'Follow-up schedule proposal saved.',
      });
      await loadFollowUps();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'AI Follow-Up Scheduling Error',
        description: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setSchedulingFollowUp(false);
    }
  }

  async function handleSendReminder() {
    if (!activeCase) return;
    setSendingReminder(true);
    try {
      const res = await fetch(
        `/api/follow-ups/${encodeURIComponent(activeCase.case_id)}/remind`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channel: activeCase.contact_preference || 'SMS',
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to send reminder',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      if (json.case) setActiveCase(json.case as FollowUpCase);
      pushToast({
        type: 'success',
        title: `Patient reminder logged (${activeCase.contact_preference || 'SMS'})`,
        description: `Total reminders sent: ${json.case?.reminders_sent ?? activeCase.reminders_sent + 1}`,
      });
      await loadFollowUps();
    } finally {
      setSendingReminder(false);
    }
  }

  async function handleCloseCase() {
    if (!activeCase) return;
    setClosingCase(true);
    try {
      const res = await fetch(
        `/api/follow-ups/${encodeURIComponent(activeCase.case_id)}/close`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ closure_reason: closureReason }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Failed to close case',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      if (json.case) setActiveCase(json.case as FollowUpCase);
      pushToast({
        type: 'success',
        title: `Case ${activeCase.case_id} closed`,
        description: `Closure reason: ${closureReason}`,
      });
      await loadFollowUps();
    } finally {
      setClosingCase(false);
    }
  }

  const isClinician =
    currentUser?.role === 'RADIOLOGIST' || currentUser?.role === 'DOCTOR';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            <ClipboardCheck className="h-6 w-6 text-teal-600" />
            Follow-Up &amp; Close Orchestrator (IFFA)
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Stage 5 Incidental Finding Follow-Up Orchestration · Deterministic
            Confidence Routing, Human Review Gates &amp; Overdue Escalation
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Project 6 Live Health Pill */}
          <span
            title={
              health?.online
                ? `Project 6 Follow-Up & Close Agent (${health.url}) · Ruleset: ${health.ruleset_id || 'IFU-CONFIDENCE-POC-001'} v${health.ruleset_version || '1.0.0'} · Checkpointer: ${health.checkpointer || 'sqlite'}`
                : health?.error || 'Project 6 Follow-Up & Close Agent (:8092) is offline'
            }
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ${
              health?.online
                ? 'bg-teal-50 text-teal-900 ring-teal-300'
                : 'bg-amber-50 text-amber-800 ring-amber-300'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                health?.online
                  ? 'animate-pulse bg-emerald-500'
                  : 'bg-amber-500'
              }`}
            />
            <Bot className="h-3.5 w-3.5" />
            <span>
              {health?.online
                ? health.llm_mode === 'openai'
                  ? `OpenAI · ${health.llm_model || 'gpt-5'}`
                  : `Rules Fallback · ${health.llm_model || 'gpt-5'}`
                : 'Agent Offline (:8092)'}
            </span>
            <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 ring-1 ring-slate-200">
              {health?.ruleset_id || 'IFU-CONFIDENCE-POC-001'} v
              {health?.ruleset_version || '1.0.0'}
            </span>
          </span>

          {/* Overdue Sweep Date + Button */}
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1">
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              title="Optional as-of date for Overdue Sweep simulation"
              className="rounded border-0 bg-transparent text-xs text-slate-700 focus:outline-none"
            />
            <button
              type="button"
              disabled={sweepingOverdue}
              onClick={() => void handleOverdueSweep()}
              className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {sweepingOverdue ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Clock className="h-3.5 w-3.5" />
              )}
              Run Overdue Sweep
            </button>
          </div>

          <button
            type="button"
            disabled={seedingDemo}
            onClick={() => void handleDemoSeed()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-teal-700 disabled:opacity-50"
          >
            {seedingDemo ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Load Demo Cases
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadFollowUps()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Stage 5 -> 6 Sentinel KPI Strip (5 Cards) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Open / Pending Review
          </p>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-sky-900">
              {kpis.open_pending_review}
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              of {kpis.total_cases} total · {kpis.scheduled_count} sched
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Confidence Band Breakdown
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() =>
                setBandFilter((b) => (b === 'HIGH' ? 'ALL' : 'HIGH'))
              }
              className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-800 ring-1 ring-emerald-300"
            >
              GREEN {kpis.band_counts.HIGH}
            </button>
            <button
              type="button"
              onClick={() =>
                setBandFilter((b) => (b === 'MEDIUM' ? 'ALL' : 'MEDIUM'))
              }
              className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-900 ring-1 ring-amber-300"
            >
              AMBER {kpis.band_counts.MEDIUM}
            </button>
            <button
              type="button"
              onClick={() => setBandFilter((b) => (b === 'LOW' ? 'ALL' : 'LOW'))}
              className="rounded bg-orange-50 px-1.5 py-0.5 text-orange-900 ring-1 ring-orange-300"
            >
              ORANGE {kpis.band_counts.LOW}
            </button>
            <button
              type="button"
              onClick={() =>
                setBandFilter((b) => (b === 'VERY_LOW' ? 'ALL' : 'VERY_LOW'))
              }
              className="rounded bg-rose-100 px-1.5 py-0.5 text-rose-900 ring-1 ring-rose-300"
            >
              RED {kpis.band_counts.VERY_LOW}
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
            Hard-Stops &amp; Blocked Approvals
          </p>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-rose-700">
              {kpis.hard_stop_count}
            </span>
            <span className="text-[11px] font-semibold text-slate-600">
              {kpis.blocked_approval_count} blocked
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
            Overdue &amp; Escalated
          </p>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-amber-800">
              {kpis.overdue_count}
            </span>
            <span className="text-[11px] font-semibold text-rose-700">
              {kpis.escalated_count} escalated
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            On-Time &amp; Override Rate %
          </p>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-emerald-700">
              {kpis.on_time_rate_pct.toFixed(0)}%
            </span>
            <span className="text-[11px] font-semibold text-slate-600">
              Override {kpis.override_rate_pct.toFixed(0)}%
            </span>
          </div>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-slate-500">
            <Filter className="h-3.5 w-3.5" />
            Filters:
          </span>
          <select
            value={bandFilter}
            onChange={(e) => setBandFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-800"
          >
            <option value="ALL">All Confidence Bands</option>
            <option value="HIGH">HIGH (GREEN · 90–100)</option>
            <option value="MEDIUM">MEDIUM (AMBER · 75–89)</option>
            <option value="LOW">LOW (ORANGE · 50–74)</option>
            <option value="VERY_LOW">VERY_LOW (RED · 0–49)</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-800"
          >
            <option value="ALL">All Lifecycle States</option>
            <option value="open">Open</option>
            <option value="scheduled">Scheduled</option>
            <option value="awaiting_radiology">Awaiting Radiology</option>
            <option value="escalated">Escalated</option>
            <option value="completed">Completed</option>
            <option value="closed">Closed</option>
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-100">
            <input
              type="checkbox"
              checked={overdueOnly}
              onChange={(e) => setOverdueOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600"
            />
            Overdue Only
          </label>
        </div>

        <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search case ID, patient, MRN, accession, finding…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-teal-600 focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {/* Follow-Up Cases Worklist Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700">
          <span>Follow-Up &amp; Close Worklist ({sortedCases.length} cases)</span>
          <span className="font-normal text-slate-500">
            Workflow routing score only — not a diagnostic probability
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
              <tr>
                <SortableHeader
                  label="Case ID / Patient"
                  columnKey="case_id"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="6-Field Finding & Guideline"
                  columnKey="finding"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Confidence Score"
                  columnKey="confidence"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Suggested → Final"
                  columnKey="outcome"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Lifecycle / Due / Tier"
                  columnKey="lifecycle"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Action"
                  columnKey="action"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  align="right"
                  className="px-4 py-3 text-right"
                />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedCases.map((c) => {
                const bandColor = resolveBandColor(c.confidence_band, c.ui_color);
                const hardStops = c.hard_stops_triggered || [];
                return (
                  <tr
                    key={c.case_id}
                    className={`transition hover:bg-slate-50 ${
                      c.overdue === 1 ? 'bg-amber-50/30' : ''
                    }`}
                  >
                    <td className="px-4 py-3 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-900">
                          {c.case_id}
                        </span>
                        {c.modality && <ModalityBadge modality={c.modality} />}
                      </div>
                      <p className="mt-1 font-semibold text-slate-900">
                        {c.patient_name || 'Patient'}{' '}
                        <span className="font-mono font-normal text-slate-500">
                          ({c.mrn})
                        </span>
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        ACC: {c.accession_number}
                      </p>
                    </td>

                    <td className="max-w-xs px-4 py-3 align-top">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-bold text-slate-900">
                          {c.finding}
                        </span>
                        {c.urgent_flag === 1 && (
                          <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">
                            Urgent
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-600">
                        {[
                          c.location,
                          c.size_value != null
                            ? `${c.size_value} ${c.size_unit || 'mm'}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Location/size unspecified'}
                      </p>
                      <p className="mt-0.5 text-[11px] font-medium text-teal-800">
                        Next: {c.next_exam || '—'}{' '}
                        {c.interval_value != null
                          ? `in ${c.interval_value} ${c.interval_unit || 'months'}`
                          : ''}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {c.guideline && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                            {c.guideline}
                          </span>
                        )}
                        {c.recommended_action_text && (
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">
                            {c.recommended_action_text}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top">
                      <div className="flex items-center gap-2.5">
                        <ConfidenceScoreRing
                          score={c.confidence_score}
                          band={c.confidence_band}
                          uiColor={c.ui_color}
                          size="sm"
                        />
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${bandBadgeClasses(bandColor)}`}
                          >
                            {bandColor} · {c.confidence_band}
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            {hardStops.length > 0 && (
                              <span
                                title={hardStops.map((h) => h.id).join(', ')}
                                className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white"
                              >
                                <ShieldAlert className="h-2.5 w-2.5" />
                                {hardStops.length} Hard-Stop
                              </span>
                            )}
                            {c.approval_enabled === 0 && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold text-slate-700 ring-1 ring-slate-300">
                                <Lock className="h-2.5 w-2.5" />
                                Blocked
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top">
                      <div className="space-y-1 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                            {c.suggested_outcome || '—'}
                          </span>
                          <ArrowRight className="h-3 w-3 text-slate-400" />
                          <span
                            className={`rounded px-2 py-0.5 font-bold ${
                              c.final_outcome
                                ? 'bg-teal-50 text-teal-900 ring-1 ring-teal-200'
                                : 'bg-slate-50 text-slate-400 ring-1 ring-slate-200'
                            }`}
                          >
                            {c.final_outcome || 'Pending'}
                          </span>
                        </div>
                        {c.decision_action && (
                          <p className="text-[10px] text-slate-500">
                            Action:{' '}
                            <span className="font-mono font-semibold text-slate-700">
                              {c.decision_action}
                            </span>
                            {c.decided_by ? ` by ${c.decided_by}` : ''}
                          </p>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top">
                      <div className="space-y-1">
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadgeClasses(c.status)}`}
                        >
                          {c.status.replace('_', ' ')}
                        </span>
                        <p className="text-[11px] text-slate-600">
                          Due: <strong>{formatDate(c.due_date)}</strong>
                        </p>
                        <div className="flex flex-wrap items-center gap-1">
                          {c.overdue === 1 && (
                            <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 ring-1 ring-rose-300">
                              Overdue +{c.days_overdue}d
                            </span>
                          )}
                          {c.escalation_level > 0 && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300">
                              Tier {c.escalation_level}
                            </span>
                          )}
                        </div>
                        {c.follow_up_schedule &&
                          (c.follow_up_schedule.proposal_id ||
                            c.follow_up_schedule.scheduled_date_time) && (
                            <div className="pt-0.5">
                              <span
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${
                                  c.follow_up_schedule.status === 'CONFIRMED'
                                    ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
                                    : 'bg-purple-50 text-purple-900 ring-purple-300'
                                }`}
                              >
                                <Sparkles className="h-2.5 w-2.5" />
                                {c.follow_up_schedule.status === 'CONFIRMED'
                                  ? `Booked ${c.follow_up_schedule.scheduled_date_time?.slice(0, 10) || c.follow_up_schedule.proposed_date || ''}`
                                  : `AI Slot: ${c.follow_up_schedule.proposed_date || ''} ${c.follow_up_schedule.proposed_time || ''}${c.follow_up_schedule.proposed_room ? ` · ${c.follow_up_schedule.proposed_room}` : ''}`}
                              </span>
                            </div>
                          )}
                      </div>
                    </td>

                    <td className="px-4 py-3 text-right align-top">
                      <button
                        type="button"
                        onClick={() => syncModalFromCase(c)}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-slate-800"
                      >
                        Review Case
                      </button>
                    </td>
                  </tr>
                );
              })}

              {!loading && sortedCases.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-12 text-center text-sm text-slate-400"
                  >
                    No follow-up cases match the current filters. Click{' '}
                    <strong>Load Demo Cases</strong> to seed Stage 5 IFFA
                    scenarios.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Case Review & Confidence Breakdown Modal */}
      {activeCase && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-teal-300 bg-white shadow-2xl">
            {(() => {
              const bandColor = resolveBandColor(
                activeCase.confidence_band,
                activeCase.ui_color
              );
              const hardStops = activeCase.hard_stops_triggered || [];
              const penalties = activeCase.penalties_applied || [];
              const evidenceReviewed = activeCase.evidence_reviewed === 1;
              const approvalEnabled = activeCase.approval_enabled === 1;
              const canApprove =
                evidenceReviewed && approvalEnabled && hardStops.length === 0;
              const approveBlockedReason = !evidenceReviewed
                ? 'Confirm "I have reviewed the source evidence" first.'
                : hardStops.length > 0
                  ? `Approval blocked by hard-stop(s): ${hardStops.map((h) => h.id).join(', ')}`
                  : !approvalEnabled
                    ? `Confidence band ${activeCase.confidence_band} blocks admin approval; clinical escalation required.`
                    : '';
              const outcomeChanged =
                Boolean(activeCase.suggested_outcome) &&
                selectedOutcome !== activeCase.suggested_outcome;
              const showClinicalResolve =
                isClinician &&
                (activeCase.status === 'escalated' ||
                  !approvalEnabled ||
                  hardStops.length > 0);

              return (
                <>
                  {/* Modal Header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-teal-200 bg-teal-50/70 px-6 py-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <ClipboardCheck className="h-4 w-4 text-teal-700" />
                        <h2 className="text-base font-bold text-slate-900">
                          IFFA Case Review — {activeCase.case_id}
                        </h2>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${bandBadgeClasses(bandColor)}`}
                        >
                          {bandColor} · {activeCase.confidence_band} (
                          {Math.round(activeCase.confidence_score)}/100)
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadgeClasses(activeCase.status)}`}
                        >
                          {activeCase.status.replace('_', ' ')}
                        </span>
                        <span className="rounded bg-white px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700 ring-1 ring-slate-200">
                          row_version v{activeCase.row_version}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {activeCase.patient_name || 'Patient'} · MRN:{' '}
                        <span className="font-mono font-semibold">
                          {activeCase.mrn}
                        </span>{' '}
                        · ACC:{' '}
                        <span className="font-mono font-semibold">
                          {activeCase.accession_number}
                        </span>{' '}
                        · Thread:{' '}
                        <span className="font-mono">{activeCase.thread_id}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveCase(null)}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-teal-100 hover:text-slate-900"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>

                  {/* Modal Body */}
                  <div className="flex-1 space-y-4 overflow-y-auto p-6 text-xs">
                    {/* Disclaimer Banner */}
                    <div className="flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-950">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                      <p className="font-semibold">
                        Workflow routing score only — not a diagnostic
                        probability.{' '}
                        <span className="font-normal">
                          Hard-stop conditions override numeric scores and
                          require human/clinical verification before downstream
                          actions.
                        </span>
                      </p>
                    </div>

                    {/* Hard-Stops Triggered Alert Boxes */}
                    {hardStops.length > 0 && (
                      <div className="space-y-2">
                        {hardStops.map((hs) => (
                          <div
                            key={hs.id}
                            className="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-rose-950"
                          >
                            <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                            <div className="flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs font-extrabold uppercase text-rose-800">
                                  HARD-STOP: {hs.id}
                                </span>
                                <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                  MAX SCORE {hs.force_score_max} · {hs.action}
                                </span>
                              </div>
                              <p className="mt-0.5 text-rose-900">{hs.reason}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Source Evidence + Confirmation Gate */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                            Source Report Evidence &amp; Character Span
                          </h3>
                          <p className="text-[11px] text-slate-500">
                            Report {activeCase.report_id || '—'} · Span{' '}
                            <span className="font-mono">
                              [{activeCase.evidence_start ?? '—'}:
                              {activeCase.evidence_end ?? '—'}]
                            </span>
                            {activeCase.evidence_ids?.length > 0 && (
                              <>
                                {' '}
                                · Evidence IDs:{' '}
                                <span className="font-mono">
                                  {activeCase.evidence_ids.join(', ')}
                                </span>
                              </>
                            )}
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={markingEvidence || evidenceReviewed}
                          onClick={() => void handleMarkEvidenceReviewed()}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                            evidenceReviewed
                              ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                              : 'bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50'
                          }`}
                        >
                          {markingEvidence ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : evidenceReviewed ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          )}
                          {evidenceReviewed
                            ? 'Source Evidence Reviewed'
                            : 'I have reviewed the source evidence'}
                        </button>
                      </div>

                      <blockquote className="mt-2.5 rounded-lg border border-slate-200 bg-white p-3 font-medium italic text-slate-900">
                        “{activeCase.evidence_sentence || 'No evidence sentence recorded.'}”
                      </blockquote>

                      {evidenceReviewed && (
                        <p className="mt-2 text-[11px] font-medium text-emerald-800">
                          Reviewed by{' '}
                          <strong>
                            {activeCase.evidence_reviewed_by || 'Clinician'}
                          </strong>{' '}
                          on {formatDateTime(activeCase.evidence_reviewed_at)}
                        </p>
                      )}
                    </div>

                    {/* 6-Field Recommendation & Prior Comparison */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                      <div className="rounded-xl border border-slate-200 bg-white p-4 lg:col-span-8">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          6-Field Structured Recommendation
                        </h3>
                        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                          <div className="rounded-lg bg-slate-50 p-2.5">
                            <p className="text-[10px] font-bold uppercase text-slate-500">
                              1. Finding
                            </p>
                            <p className="mt-0.5 font-bold text-slate-900">
                              {activeCase.finding}
                            </p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-2.5">
                            <p className="text-[10px] font-bold uppercase text-slate-500">
                              2. Location
                            </p>
                            <p className="mt-0.5 font-semibold text-slate-800">
                              {activeCase.location || '—'}
                            </p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-2.5">
                            <p className="text-[10px] font-bold uppercase text-slate-500">
                              3. Size
                            </p>
                            <p className="mt-0.5 font-mono font-bold text-slate-900">
                              {activeCase.size_value != null
                                ? `${activeCase.size_value} ${activeCase.size_unit || 'mm'}`
                                : '—'}
                            </p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-2.5">
                            <p className="text-[10px] font-bold uppercase text-slate-500">
                              4. Next Exam
                            </p>
                            <p className="mt-0.5 font-semibold text-teal-900">
                              {activeCase.next_exam || '—'}
                            </p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-2.5">
                            <p className="text-[10px] font-bold uppercase text-slate-500">
                              5. Interval
                            </p>
                            <p className="mt-0.5 font-semibold text-slate-900">
                              {activeCase.interval_value != null
                                ? `${activeCase.interval_value} ${activeCase.interval_unit || 'months'}`
                                : '—'}
                            </p>
                          </div>
                          <div className="rounded-lg bg-slate-50 p-2.5">
                            <p className="text-[10px] font-bold uppercase text-slate-500">
                              6. Action
                            </p>
                            <p className="mt-0.5 font-semibold text-slate-900">
                              {activeCase.recommended_action_text || '—'}
                            </p>
                          </div>
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="rounded bg-teal-50 px-2 py-0.5 font-semibold text-teal-800 ring-1 ring-teal-200">
                            Guideline: {activeCase.guideline || 'General / ACR'}
                          </span>
                          {activeCase.needs_human_review === 1 && (
                            <span className="rounded bg-amber-50 px-2 py-0.5 font-semibold text-amber-900 ring-1 ring-amber-200">
                              Needs Human Review
                              {activeCase.human_review_reasons?.length > 0
                                ? `: ${activeCase.human_review_reasons.join('; ')}`
                                : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200 bg-white p-4 lg:col-span-4">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          Prior Comparison
                        </h3>
                        <dl className="mt-3 space-y-2 text-xs">
                          <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5">
                            <dt className="text-slate-500">Status</dt>
                            <dd className="font-bold capitalize text-slate-900">
                              {activeCase.comparison_status || 'new'}
                            </dd>
                          </div>
                          <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5">
                            <dt className="text-slate-500">Prior Accession</dt>
                            <dd className="font-mono font-semibold text-slate-800">
                              {activeCase.prior_accession || 'None'}
                            </dd>
                          </div>
                          <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5">
                            <dt className="text-slate-500">Prior Size</dt>
                            <dd className="font-mono font-semibold text-slate-800">
                              {activeCase.prior_size || '—'}
                            </dd>
                          </div>
                        </dl>
                      </div>
                    </div>

                    {/* Confidence Breakdown + 7 Component Bars + Penalties */}
                    <div className="rounded-xl border border-slate-200 bg-white p-4">
                      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-3.5">
                        <div className="flex items-center gap-4">
                          <ConfidenceScoreRing
                            score={activeCase.confidence_score}
                            band={activeCase.confidence_band}
                            uiColor={activeCase.ui_color}
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-bold text-slate-900">
                                Confidence Breakdown
                              </h3>
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${bandBadgeClasses(bandColor)}`}
                              >
                                {activeCase.confidence_band} · {bandColor}
                              </span>
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                  approvalEnabled
                                    ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                                    : 'bg-rose-100 text-rose-800 ring-1 ring-rose-300'
                                }`}
                              >
                                approval_enabled:{' '}
                                {approvalEnabled ? 'true' : 'false'}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-600">
                              Priority:{' '}
                              <span className="font-mono font-semibold">
                                {activeCase.case_priority || '—'}
                              </span>{' '}
                              · Workflow Action:{' '}
                              <span className="font-mono font-bold text-slate-900">
                                {activeCase.recommended_workflow_action}
                              </span>
                            </p>
                          </div>
                        </div>

                        <div className="text-right font-mono text-[10px] text-slate-500">
                          <p>
                            Ruleset:{' '}
                            <strong className="text-slate-700">
                              {activeCase.ruleset_id || 'IFU-CONFIDENCE-POC-001'}
                            </strong>{' '}
                            v{activeCase.ruleset_version || '1.0.0'}
                          </p>
                          <p>
                            Model:{' '}
                            <strong className="text-slate-700">
                              {activeCase.model_version_id || '—'}
                            </strong>
                          </p>
                          <p>
                            Corr: {activeCase.correlation_id || '—'} ·{' '}
                            {formatDateTime(activeCase.calculation_timestamp)}
                          </p>
                        </div>
                      </div>

                      {/* 7 Weighted Component Bars */}
                      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                        {COMPONENT_META.map((comp) => {
                          const val = Math.round(
                            Number(activeCase.component_scores?.[comp.key] ?? 0)
                          );
                          return (
                            <div
                              key={comp.key}
                              className="rounded-lg bg-slate-50 p-2.5"
                            >
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-semibold text-slate-800">
                                  {comp.label}{' '}
                                  <span className="font-mono text-slate-400">
                                    ({comp.weight})
                                  </span>
                                </span>
                                <span className="font-mono font-bold text-slate-900">
                                  {val}/100
                                </span>
                              </div>
                              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${componentBarClass(val)}`}
                                  style={{
                                    width: `${Math.max(0, Math.min(100, val))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Penalties Applied */}
                      <div className="mt-4 border-t border-slate-100 pt-3">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                          Penalties Applied ({penalties.length})
                        </p>
                        {penalties.length === 0 ? (
                          <p className="mt-1 text-[11px] text-emerald-700">
                            No confidence penalties applied.
                          </p>
                        ) : (
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {penalties.map((p) => (
                              <span
                                key={p.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-950"
                              >
                                <span className="font-mono font-bold text-rose-700">
                                  -{p.points}
                                </span>
                                <span className="font-mono">{p.id}</span>
                                {p.reason && (
                                  <span className="font-normal text-amber-800">
                                    · {p.reason}
                                  </span>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Collapsible Simulate / Re-score Signals Panel */}
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40">
                      <button
                        type="button"
                        onClick={() => setRescoreOpen((v) => !v)}
                        className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-bold text-indigo-950 hover:bg-indigo-50"
                      >
                        <span className="flex items-center gap-2">
                          {rescoreOpen ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                          <Sliders className="h-3.5 w-3.5 text-indigo-600" />
                          Simulate / Re-score Signals (IFU-CONFIDENCE-POC-001)
                        </span>
                        <span className="text-[11px] font-normal text-indigo-700">
                          Test penalties, hard-stops &amp; band routing live
                        </span>
                      </button>

                      {rescoreOpen && (
                        <div className="space-y-3 border-t border-indigo-200 bg-white p-4">
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div>
                              <label className="mb-1 block font-semibold text-slate-700">
                                raw_probability (0.00 – 1.00)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                max={1}
                                value={signals.raw_probability ?? 0.92}
                                onChange={(e) =>
                                  setSignals((s) => ({
                                    ...s,
                                    raw_probability: Number(e.target.value),
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                              />
                            </div>

                            <div>
                              <label className="mb-1 block font-semibold text-slate-700">
                                model_version_status
                              </label>
                              <select
                                value={signals.model_version_status || 'ACTIVE'}
                                onChange={(e) =>
                                  setSignals((s) => ({
                                    ...s,
                                    model_version_status: e.target.value,
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                              >
                                <option value="ACTIVE">ACTIVE</option>
                                <option value="RETIRED">
                                  RETIRED (Hard-Stop 0)
                                </option>
                                <option value="UNAVAILABLE">
                                  UNAVAILABLE (Hard-Stop 0)
                                </option>
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                            {(
                              [
                                ['no_key_image', 'no_key_image (-30 ev)'],
                                [
                                  'source_instance_unavailable',
                                  'source_instance_unavailable (Hard-Stop)',
                                ],
                                [
                                  'severe_motion_or_artifact',
                                  'severe_motion_or_artifact (-50 img)',
                                ],
                                [
                                  'report_explicitly_conflicts_with_ai',
                                  'report_explicitly_conflicts_with_ai (-20 pen)',
                                ],
                                [
                                  'unsupported_finding_type',
                                  'unsupported_finding_type (Hard-Stop)',
                                ],
                                [
                                  'identifier_mismatch_or_patient_conflict',
                                  'identifier_mismatch_or_patient_conflict (Hard-Stop)',
                                ],
                                ['ood_flag', 'ood_flag (-25 pen)'],
                              ] as Array<[keyof FollowUpSignalOverrides, string]>
                            ).map(([field, label]) => (
                              <label
                                key={String(field)}
                                className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] font-mono text-slate-800 hover:bg-slate-100"
                              >
                                <input
                                  type="checkbox"
                                  checked={Boolean(signals[field])}
                                  onChange={(e) =>
                                    setSignals((s) => ({
                                      ...s,
                                      [field]: e.target.checked,
                                    }))
                                  }
                                  className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                                />
                                <span className="truncate">{label}</span>
                              </label>
                            ))}
                          </div>

                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={rescoring}
                              onClick={() => void handleRescore()}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                            >
                              {rescoring ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sliders className="h-3.5 w-3.5" />
                              )}
                              {rescoring
                                ? 'Re-scoring…'
                                : 'Apply & Re-score via Project 6'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Decision Controls (Optimistic Locking + Gate Checks) */}
                    <div className="rounded-xl border border-slate-200 bg-white p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                          Human-in-the-Loop Decision Gate
                        </h3>
                        <span className="font-mono text-[11px] text-slate-500">
                          Suggested:{' '}
                          <strong className="text-slate-800">
                            {activeCase.suggested_outcome || 'Plan next visit'}
                          </strong>
                        </span>
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Outcome Selection
                          </label>
                          <select
                            value={selectedOutcome}
                            onChange={(e) =>
                              setSelectedOutcome(
                                e.target.value as FollowUpOutcome
                              )
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-900"
                          >
                            {OUTCOME_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Decision / Addendum Notes
                          </label>
                          <input
                            type="text"
                            value={decisionReason}
                            onChange={(e) => setDecisionReason(e.target.value)}
                            placeholder={
                              selectedOutcome === 'Return to radiology'
                                ? 'Addendum request note for radiologist…'
                                : 'Clinical review rationale…'
                            }
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900"
                          />
                        </div>
                      </div>

                      {outcomeChanged && (
                        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
                          <label className="mb-1 block font-bold text-amber-950">
                            Outcome Change Reason Required (changed from{' '}
                            {activeCase.suggested_outcome} → {selectedOutcome})
                          </label>
                          <input
                            type="text"
                            value={outcomeChangeReason}
                            onChange={(e) =>
                              setOutcomeChangeReason(e.target.value)
                            }
                            placeholder="Explain clinical or operational reason for overriding suggested outcome…"
                            className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-slate-900"
                          />
                        </div>
                      )}

                      {/* Gate Block Notice */}
                      {!canApprove && (
                        <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-900">
                          <Lock className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                          <span>Approve disabled: {approveBlockedReason}</span>
                        </div>
                      )}

                      {/* Reject & Escalate Parameter Inputs */}
                      <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                            Rejection Reason Code (for Reject)
                          </label>
                          <select
                            value={rejectionReasonCode}
                            onChange={(e) =>
                              setRejectionReasonCode(e.target.value)
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          >
                            {REJECTION_REASON_CODES.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                            Escalation Reason Code (for Escalate)
                          </label>
                          <select
                            value={escalationReasonCode}
                            onChange={(e) =>
                              setEscalationReasonCode(e.target.value)
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          >
                            {ESCALATION_REASON_CODES.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                            Target Review Role (for Escalate)
                          </label>
                          <select
                            value={targetReviewRole}
                            onChange={(e) =>
                              setTargetReviewRole(e.target.value)
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          >
                            {TARGET_REVIEW_ROLES.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Clinical Resolution (RADIOLOGIST / DOCTOR only on escalated/blocked cases) */}
                      {showClinicalResolve && (
                        <div className="mt-3 rounded-xl border border-purple-300 bg-purple-50/70 p-3.5">
                          <div className="flex items-center gap-1.5 font-bold text-purple-950">
                            <Stethoscope className="h-4 w-4 text-purple-700" />
                            Clinical Resolution (Radiologist / Doctor Override)
                          </div>
                          <p className="mt-0.5 text-[11px] text-purple-800">
                            Resolve blocked or escalated case by documenting
                            hard-stop reconciliation and executing{' '}
                            <strong>{selectedOutcome}</strong>.
                          </p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <input
                              type="text"
                              value={reconciliationNote}
                              onChange={(e) =>
                                setReconciliationNote(e.target.value)
                              }
                              placeholder="Required: hard-stop reconciliation & clinical sign-off note…"
                              className="min-w-[260px] flex-1 rounded-lg border border-purple-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                            />
                            <button
                              type="button"
                              disabled={submittingDecision !== null}
                              onClick={() =>
                                void handleDecision('clinical_resolve')
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-purple-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-purple-800 disabled:opacity-50"
                            >
                              {submittingDecision === 'clinical_resolve' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Stethoscope className="h-3.5 w-3.5" />
                              )}
                              Clinical Resolve
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Primary Action Buttons */}
                      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3">
                        <button
                          type="button"
                          disabled={submittingDecision !== null}
                          onClick={() => void handleDecision('escalate')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                          <ShieldAlert className="h-3.5 w-3.5" />
                          {submittingDecision === 'escalate'
                            ? 'Escalating…'
                            : 'Escalate'}
                        </button>

                        <button
                          type="button"
                          disabled={
                            !evidenceReviewed || submittingDecision !== null
                          }
                          title={
                            !evidenceReviewed
                              ? 'Confirm source evidence review before rejecting'
                              : 'Reject follow-up recommendation'
                          }
                          onClick={() => void handleDecision('reject')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {submittingDecision === 'reject'
                            ? 'Rejecting…'
                            : 'Reject'}
                        </button>

                        <button
                          type="button"
                          disabled={
                            !canApprove || submittingDecision !== null
                          }
                          title={
                            approveBlockedReason ||
                            'Approve outcome and run Coordinator handoff'
                          }
                          onClick={() => void handleDecision('approve')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-teal-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {submittingDecision === 'approve'
                            ? 'Approving…'
                            : 'Approve'}
                        </button>
                      </div>
                    </div>

                    {/* Coordinator Actions & Timeline */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      <div className="rounded-xl border border-slate-200 bg-white p-4">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          Coordinator Actions &amp; Order Link
                        </h3>

                        {activeCase.follow_up_order_id ? (
                          <div className="mt-3 space-y-2.5 rounded-xl border border-purple-300 bg-purple-50/70 p-3.5">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="flex items-center gap-1.5 text-[11px] font-bold text-purple-950">
                                  <Sparkles className="h-3.5 w-3.5 text-purple-600" />
                                  AI Scheduled Follow-Up (Project 4)
                                </p>
                                <p className="mt-0.5 font-mono text-xs font-bold text-purple-900">
                                  {activeCase.follow_up_order_id} · ACC:{' '}
                                  {activeCase.follow_up_accession_number || '—'}
                                </p>
                                <p className="text-[11px] text-purple-800">
                                  Patient: {activeCase.patient_name || activeCase.mrn} (
                                  {activeCase.mrn})
                                </p>
                              </div>

                              {activeCase.follow_up_schedule?.status && (
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                    activeCase.follow_up_schedule.status === 'CONFIRMED'
                                      ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                                      : activeCase.follow_up_schedule.status === 'PENDING_CONFIRMATION'
                                        ? 'bg-purple-600 text-white'
                                        : 'bg-slate-100 text-slate-700 ring-1 ring-slate-300'
                                  }`}
                                >
                                  {activeCase.follow_up_schedule.status}
                                </span>
                              )}
                            </div>

                            {activeCase.follow_up_schedule &&
                            activeCase.follow_up_schedule.status !== 'REJECTED' &&
                            (activeCase.follow_up_schedule.proposal_id ||
                              activeCase.follow_up_schedule.scheduled_date_time) ? (
                              (() => {
                                const sched = activeCase.follow_up_schedule!;
                                const isConfirmed =
                                  sched.status === 'CONFIRMED' ||
                                  sched.order_status === 'Scheduled';
                                const displayDate = isConfirmed
                                  ? sched.scheduled_date_time?.slice(0, 10) ||
                                    sched.proposed_date ||
                                    ''
                                  : sched.proposed_date || '';
                                const displayTime = isConfirmed
                                  ? sched.scheduled_date_time?.slice(11, 16) ||
                                    sched.proposed_time ||
                                    ''
                                  : sched.proposed_time || '';
                                const displayRoom = isConfirmed
                                  ? sched.scheduled_location || sched.proposed_room
                                  : sched.proposed_room;
                                const scheduleHref =
                                  !isConfirmed && sched.proposal_id
                                    ? `/schedule?date=${encodeURIComponent(displayDate)}&proposalId=${encodeURIComponent(String(sched.proposal_id))}`
                                    : `/schedule?date=${encodeURIComponent(displayDate)}`;

                                return (
                                  <div className="space-y-2 rounded-lg border border-purple-200 bg-white p-2.5 text-[11px]">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div>
                                        <p className="font-mono font-bold text-slate-900">
                                          {displayDate} {displayTime}
                                          {displayRoom ? ` · ${displayRoom}` : ''}
                                          {sched.proposed_floor
                                            ? ` (${sched.proposed_floor})`
                                            : ''}
                                        </p>
                                        <p className="text-[10px] text-slate-500">
                                          {sched.proposed_ae_title
                                            ? `AE: ${sched.proposed_ae_title}`
                                            : ''}
                                          {sched.confidence_score != null
                                            ? `${sched.proposed_ae_title ? ' · ' : ''}AI Confidence: ${Math.round(sched.confidence_score)}%`
                                            : ''}
                                          {sched.order_status
                                            ? ` · Order: ${sched.order_status}`
                                            : ''}
                                        </p>
                                      </div>

                                      <Link
                                        href={scheduleHref}
                                        className="inline-flex items-center gap-1 rounded-lg bg-purple-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-purple-700"
                                      >
                                        <CalendarClock className="h-3.5 w-3.5" />
                                        {isConfirmed
                                          ? 'View on Schedule →'
                                          : 'Review & Confirm on Schedule →'}
                                      </Link>
                                    </div>

                                    {sched.rationale && (
                                      <p className="text-[11px] text-slate-600">
                                        {sched.rationale}
                                      </p>
                                    )}
                                  </div>
                                );
                              })()
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-purple-300 bg-white p-2.5 text-[11px]">
                                <span className="text-purple-900">
                                  No active Project 4 AI slot proposal attached
                                  yet.
                                </span>
                                <button
                                  type="button"
                                  disabled={schedulingFollowUp}
                                  onClick={() => void handleRetryAiSchedule()}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-purple-700 disabled:opacity-50"
                                >
                                  {schedulingFollowUp ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="h-3.5 w-3.5" />
                                  )}
                                  {schedulingFollowUp
                                    ? 'Scheduling…'
                                    : 'AI Schedule Follow-Up (Project 4)'}
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <p className="mt-2.5 text-[11px] text-slate-500">
                            No follow-up order linked yet. Approve with{' '}
                            <strong>Plan next visit</strong> to create a
                            pre-filled order and AI schedule intake.
                          </p>
                        )}

                        {activeCase.addendum_requested === 1 && (
                          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                            <span className="flex items-center gap-1.5 font-semibold">
                              <FileWarning className="h-3.5 w-3.5 text-amber-600" />
                              Stage 5 → 4 Addendum Requested
                            </span>
                            <Link
                              href="/reports"
                              className="font-semibold text-amber-900 underline"
                            >
                              Open Reporting →
                            </Link>
                          </div>
                        )}

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                          <div>
                            <p className="font-semibold text-slate-800">
                              Patient Reminders ({activeCase.reminders_sent}{' '}
                              sent)
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Preferred channel:{' '}
                              {activeCase.contact_preference || 'SMS'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={sendingReminder}
                            onClick={() => void handleSendReminder()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-900 hover:bg-sky-100 disabled:opacity-50"
                          >
                            {sendingReminder ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <BellRing className="h-3.5 w-3.5" />
                            )}
                            Send Patient Reminder
                          </button>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                          <select
                            value={closureReason}
                            onChange={(e) => setClosureReason(e.target.value)}
                            className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          >
                            {CLOSURE_REASONS.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={
                              closingCase || activeCase.status === 'closed'
                            }
                            onClick={() => void handleCloseCase()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {activeCase.status === 'closed'
                              ? `Closed (${activeCase.closure_reason || 'Done'})`
                              : 'Close Case (Patient Status)'}
                          </button>
                        </div>
                      </div>

                      {/* Overdue Escalation History */}
                      <div className="rounded-xl border border-slate-200 bg-white p-4">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          Overdue Escalation History (Agent 2C)
                        </h3>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          Due Date: {formatDate(activeCase.due_date)} ·{' '}
                          {activeCase.overdue === 1
                            ? `Overdue by ${activeCase.days_overdue} day(s)`
                            : 'Within SLA'}
                          {activeCase.escalation_level > 0
                            ? ` · Escalation Tier ${activeCase.escalation_level}`
                            : ''}
                        </p>

                        {(activeCase.escalation_history?.length ?? 0) === 0 ? (
                          <p className="mt-3 text-[11px] text-slate-400">
                            No overdue escalation events recorded for this case.
                          </p>
                        ) : (
                          <div className="mt-2.5 max-h-48 space-y-2 overflow-y-auto">
                            {activeCase.escalation_history.map((ev, idx) => (
                              <div
                                key={`${ev.timestamp}-${idx}`}
                                className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px]"
                              >
                                <div className="flex items-center justify-between font-bold text-amber-950">
                                  <span>
                                    Tier {ev.level}: {ev.tier_name} (
                                    {ev.target_role})
                                  </span>
                                  <span className="font-mono text-[10px] text-rose-700">
                                    +{ev.days_overdue}d overdue
                                  </span>
                                </div>
                                <p className="mt-0.5 text-amber-900">
                                  {ev.reason}
                                </p>
                                <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                                  {formatDateTime(ev.timestamp)}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Collapsible LangGraph Audit Trace */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50">
                      <button
                        type="button"
                        onClick={() => setAuditTraceOpen((v) => !v)}
                        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <span className="flex items-center gap-1.5">
                          {auditTraceOpen ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                          LangGraph Audit Trace (
                          {activeCase.payload?.audit_trace?.length ?? 0} steps)
                        </span>
                        <span className="font-mono text-[10px] font-normal text-slate-500">
                          SqliteSaver Checkpoint
                        </span>
                      </button>
                      {auditTraceOpen && (
                        <div className="border-t border-slate-200 px-4 py-3">
                          {(activeCase.payload?.audit_trace?.length ?? 0) ===
                          0 ? (
                            <p className="text-[11px] text-slate-500">
                              No LangGraph trace entries recorded.
                            </p>
                          ) : (
                            <ol className="list-decimal space-y-1 pl-4 font-mono text-[11px] text-slate-700">
                              {activeCase.payload!.audit_trace.map(
                                (entry, idx) => (
                                  <li key={idx}>{formatAuditEntry(entry)}</li>
                                )
                              )}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
