'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  CheckCircle2,
  Database,
  ExternalLink,
  HardDrive,
  Lock,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import {
  ModalityBadge,
  OrderStatusBadge,
  PacsTierBadge,
  ReportStatusBadge,
  formatDateTime,
} from '@/components/ClinicalBadges';
import { SortableHeader } from '@/components/SortableHeader';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import { ViewerButtons } from '@/components/ViewerButtons';
import {
  compareSortValues,
  toTimestamp,
  useTableSort,
  type SortValue,
} from '@/lib/table-sort';
import type {
  AuditLog,
  PacsHealthResponse,
  PacsServerHealth,
  PacsStudyStatus,
  RadiologyOrderWithContext,
  SessionUser,
} from '@/lib/types';

function PacsServerBanner({ server }: { server: PacsServerHealth }) {
  const isArchive = server.tier === 'ARCHIVE';
  return (
    <div
      className={`rounded-xl border p-5 shadow-sm ${
        isArchive
          ? 'border-violet-200 bg-gradient-to-br from-white to-violet-50/50'
          : 'border-cyan-200 bg-gradient-to-br from-white to-cyan-50/50'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-11 w-11 items-center justify-center rounded-xl ${
              isArchive
                ? 'bg-violet-700 text-white'
                : 'bg-cyan-700 text-white'
            }`}
          >
            {isArchive ? (
              <HardDrive className="h-5 w-5" />
            ) : (
              <Server className="h-5 w-5" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Orthanc {isArchive ? 'Archive' : 'Active'} Server
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  server.online
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    server.online ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {server.online ? 'ONLINE' : 'OFFLINE'}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-xs text-slate-600">
              AET: {server.dicomAet || (isArchive ? 'ORTHANC_ARCHIVE' : 'ORTHANC_ACTIVE')}{' '}
              · {server.publicUrl} · Version: {server.version || 'Orthanc'}
            </p>
          </div>
        </div>

        <a
          href={`${server.publicUrl}/ui/app/`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          Orthanc Explorer 2
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-3 rounded-lg border border-slate-200/80 bg-white/80 p-3 text-xs">
        <div>
          <p className="text-[11px] font-semibold uppercase text-slate-400">
            Live Studies
          </p>
          <p className="mt-0.5 font-mono text-lg font-bold text-slate-900">
            {server.online ? (server.studyCount ?? 0) : '—'}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase text-slate-400">
            Total Instances
          </p>
          <p className="mt-0.5 font-mono text-lg font-bold text-slate-900">
            {server.online ? (server.instanceCount ?? 0) : '—'}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase text-slate-400">
            Storage Compression
          </p>
          <p className="mt-0.5 text-sm font-bold text-slate-800">
            {server.storageCompression === null
              ? isArchive
                ? 'zlib Enabled'
                : 'Uncompressed'
              : server.storageCompression
                ? 'zlib Enabled'
                : 'Uncompressed'}
          </p>
        </div>
      </div>

      {!server.online && server.error && (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 font-mono text-[11px] text-amber-900">
          {server.error}
        </p>
      )}
    </div>
  );
}

type PacsStudySortKey =
  | 'accession'
  | 'patient'
  | 'study'
  | 'status'
  | 'tier'
  | 'viewers'
  | 'move';

const PACS_STUDY_ACCESSORS: Record<
  PacsStudySortKey,
  (st: RadiologyOrderWithContext) => SortValue
> = {
  accession: (st) => st.accession_number,
  patient: (st) => st.patient_name,
  study: (st) => `${st.modality} ${st.requested_procedure_description}`,
  status: (st) => `${st.order_status} ${st.report_status || ''}`,
  tier: (st) =>
    `${st.pacs_tier} ${String(st.pacs_instance_count).padStart(6, '0')}`,
  viewers: (st) =>
    (st.viewer_urls.ohifViewerUrl ? 2 : 0) +
    (st.viewer_urls.persistentViewerUrl ? 1 : 0),
  move: (st) =>
    st.pacs_tier === 'ACTIVE'
      ? 'Move to Archive'
      : st.pacs_tier === 'ARCHIVE'
        ? 'Restore to Active'
        : 'No study',
};

const PACS_STUDY_DESC_FIRST_KEYS: readonly PacsStudySortKey[] = ['viewers'];

function defaultPacsStudyComparator(
  a: RadiologyOrderWithContext,
  b: RadiologyOrderWithContext
): number {
  return (
    compareSortValues(
      toTimestamp(a.order_date_time) ?? toTimestamp(a.last_updated_date_time),
      toTimestamp(b.order_date_time) ?? toTimestamp(b.last_updated_date_time),
      'desc'
    ) || compareSortValues(a.record_id, b.record_id, 'desc')
  );
}

type PacsAuditSortKey =
  | 'event'
  | 'accession'
  | 'tier'
  | 'details'
  | 'actor'
  | 'timestamp';

const PACS_AUDIT_ACCESSORS: Record<
  PacsAuditSortKey,
  (log: AuditLog) => SortValue
> = {
  event: (log) => log.event_type,
  accession: (log) => log.accession_number || log.record_id,
  tier: (log) =>
    log.source_tier || log.target_tier
      ? `${log.source_tier || ''} -> ${log.target_tier || ''}`
      : null,
  details: (log) => log.details,
  actor: (log) => log.actor_username || 'system',
  timestamp: (log) => toTimestamp(log.created_at) ?? log.id,
};

const PACS_AUDIT_DESC_FIRST_KEYS: readonly PacsAuditSortKey[] = ['timestamp'];

function defaultPacsAuditComparator(a: AuditLog, b: AuditLog): number {
  return b.id - a.id;
}

export default function PacsManagerPage() {
  const [studies, setStudies] = useState<RadiologyOrderWithContext[]>([]);
  const [counts, setCounts] = useState({
    active: 0,
    archive: 0,
    none: 0,
    total: 0,
  });
  const [health, setHealth] = useState<PacsHealthResponse | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  const [tier, setTier] = useState<'ALL' | 'ACTIVE' | 'ARCHIVE' | 'NONE'>(
    'ALL'
  );
  const [modality, setModality] = useState('ALL');
  const [search, setSearch] = useState('');

  const [transferringId, setTransferringId] = useState<string | null>(null);
  const [lastMoveResult, setLastMoveResult] = useState<{
    accession: string;
    sourceTier: string;
    targetTier: string;
    destInstanceCount: number;
    sourceStudyId: string;
    destStudyId: string;
  } | null>(null);

  const [liveStatus, setLiveStatus] = useState<PacsStudyStatus | null>(null);

  const {
    sortedRows: sortedStudies,
    sortKey: studySortKey,
    sortDirection: studySortDir,
    onSort: onSortStudies,
  } = useTableSort(studies, {
    accessors: PACS_STUDY_ACCESSORS,
    initialKey: null,
    defaultComparator: defaultPacsStudyComparator,
    descFirstKeys: PACS_STUDY_DESC_FIRST_KEYS,
  });

  const {
    sortedRows: sortedAuditLogs,
    sortKey: auditSortKey,
    sortDirection: auditSortDir,
    onSort: onSortAudit,
  } = useTableSort(auditLogs, {
    accessors: PACS_AUDIT_ACCESSORS,
    initialKey: 'timestamp',
    initialDirection: 'desc',
    defaultComparator: defaultPacsAuditComparator,
    descFirstKeys: PACS_AUDIT_DESC_FIRST_KEYS,
  });

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) setCurrentUser(d.user);
      })
      .catch(() => {});
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set('tier', tier);
      if (modality !== 'ALL') qs.set('modality', modality);
      if (search.trim()) qs.set('search', search.trim());

      const [studiesRes, logsRes] = await Promise.all([
        fetch(`/api/pacs/studies?${qs.toString()}`, { cache: 'no-store' }),
        fetch('/api/audit-logs?limit=35', { cache: 'no-store' }),
      ]);

      if (studiesRes.ok) {
        const sj = await studiesRes.json();
        setStudies(sj.studies || []);
        setCounts(sj.counts || { active: 0, archive: 0, none: 0, total: 0 });
        setHealth(sj.health || null);
      }
      if (logsRes.ok) {
        const lj = await logsRes.json();
        const allLogs: AuditLog[] = lj.logs || [];
        setAuditLogs(
          allLogs.filter(
            (l) =>
              l.event_type.includes('PACS') ||
              l.event_type.includes('WEBHOOK') ||
              l.event_type.includes('MWL') ||
              l.source_tier ||
              l.target_tier
          )
        );
      }
    } finally {
      setLoading(false);
    }
  }, [tier, modality, search]);

  useEffect(() => {
    const t = setTimeout(loadData, 180);
    return () => clearTimeout(t);
  }, [loadData]);

  const canTransfer =
    currentUser?.role === 'ADMIN' || currentUser?.role === 'RADIOLOGIST';

  async function handleVerifiedMove(
    study: RadiologyOrderWithContext,
    targetTier: 'ACTIVE' | 'ARCHIVE'
  ) {
    setTransferringId(study.record_id);
    try {
      const res = await fetch('/api/pacs/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: study.record_id,
          target_tier: targetTier,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: `Verified Move to ${targetTier} blocked (${res.status})`,
          description:
            json.error || 'Ensure both Orthanc Active & Archive are running.',
        });
        return;
      }

      setLastMoveResult({
        accession: study.accession_number,
        sourceTier: study.pacs_tier,
        targetTier,
        destInstanceCount: json.transfer?.destInstanceCount ?? study.pacs_instance_count,
        sourceStudyId: json.transfer?.sourceStudyId || 'verified',
        destStudyId: json.transfer?.destStudyId || 'verified',
      });

      pushToast({
        type: 'success',
        title: `Verified Move Complete: ${study.accession_number} → ${targetTier}`,
        description: `1) Peer Store OK · 2) Verified ${json.transfer?.destInstanceCount ?? ''} instances · 3) Purged source · 4) RIS SQLite updated`,
      });
      await loadData();
    } finally {
      setTransferringId(null);
    }
  }

  async function inspectLiveStudyStatus(accession: string) {
    const res = await fetch(
      `/api/pacs/study-status/${encodeURIComponent(accession)}`,
      { cache: 'no-store' }
    );
    if (res.ok) {
      const data = (await res.json()) as PacsStudyStatus;
      setLiveStatus(data);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            PACS & Archive Manager
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Dual-tier Orthanc orchestration: Verified Move between Active
            (:8042) and Archive (:8043), live DICOM health, and PersistentVision/OHIF launch
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!canTransfer && currentUser && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900">
              <Lock className="h-3.5 w-3.5" />
              Read-Only ({currentUser.role})
            </span>
          )}
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh PACS State
          </button>
        </div>
      </div>

      {/* Live Health Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {health ? (
          <>
            <PacsServerBanner server={health.active} />
            <PacsServerBanner server={health.archive} />
          </>
        ) : (
          <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
            Querying Orthanc Active (:8042) & Orthanc Archive (:8043)…
          </div>
        )}
      </div>

      {/* Verified Move Confirmation Step-by-Step Banner */}
      {lastMoveResult && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-xs text-emerald-950">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 font-bold">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Verified Move Completed for {lastMoveResult.accession} (
              {lastMoveResult.sourceTier} → {lastMoveResult.targetTier})
            </span>
            <button
              type="button"
              onClick={() => setLastMoveResult(null)}
              className="text-emerald-700 underline"
            >
              Dismiss
            </button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded bg-white/80 px-2.5 py-1.5">
              1. Orthanc Peer Store: <strong>Synchronous OK</strong>
            </div>
            <div className="rounded bg-white/80 px-2.5 py-1.5">
              2. Verified Instances:{' '}
              <strong>{lastMoveResult.destInstanceCount}</strong>
            </div>
            <div className="rounded bg-white/80 px-2.5 py-1.5">
              3. Source Study Purged: <strong>Deleted</strong>
            </div>
            <div className="rounded bg-white/80 px-2.5 py-1.5">
              4. SQLite & Audit: <strong>{lastMoveResult.targetTier}</strong>
            </div>
          </div>
        </div>
      )}

      {/* Live Study Status Probe Banner */}
      {liveStatus && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sky-950">
              Live Orthanc Probe: ACC {liveStatus.accession} (RIS Tier:{' '}
              {liveStatus.ris_pacs_tier})
            </span>
            <button
              type="button"
              onClick={() => setLiveStatus(null)}
              className="text-sky-700 underline"
            >
              Close
            </button>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-sky-200 bg-white p-2.5">
              <p className="font-semibold text-cyan-900">
                Active (:8042):{' '}
                {!liveStatus.active.online
                  ? 'Offline'
                  : liveStatus.active.available
                    ? `Present (${liveStatus.active.instanceCount} instances)`
                    : 'Not Present'}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                StudyID: {liveStatus.active.orthancStudyId || '—'}
              </p>
            </div>
            <div className="rounded-lg border border-violet-200 bg-white p-2.5">
              <p className="font-semibold text-violet-900">
                Archive (:8043):{' '}
                {!liveStatus.archive.online
                  ? 'Offline'
                  : liveStatus.archive.available
                    ? `Present (${liveStatus.archive.instanceCount} instances)`
                    : 'Not Present'}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                StudyID: {liveStatus.archive.orthancStudyId || '—'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tier Tabs + Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['ALL', `All PACS (${counts.active + counts.archive})`],
              ['ACTIVE', `Active (${counts.active})`],
              ['ARCHIVE', `Archive (${counts.archive})`],
              ['NONE', `Unacquired (${counts.none})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTier(key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                tier === key
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search accession, UID, MRN…"
              className="rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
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
        </div>
      </div>

      {/* Studies Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <SortableHeader
                  label="Accession & UID"
                  columnKey="accession"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Patient"
                  columnKey="patient"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Study / Modality"
                  columnKey="study"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Status"
                  columnKey="status"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Tier & Instances"
                  columnKey="tier"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Viewers"
                  columnKey="viewers"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Verified Move"
                  columnKey="move"
                  activeKey={studySortKey}
                  direction={studySortDir}
                  onSort={onSortStudies}
                  align="right"
                  className="px-4 py-3 text-right"
                />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-sm text-slate-400"
                  >
                    Loading PACS studies…
                  </td>
                </tr>
              ) : studies.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-sm text-slate-400"
                  >
                    No studies matched the selected tier or search.
                  </td>
                </tr>
              ) : (
                sortedStudies.map((st) => (
                  <tr key={st.record_id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <p className="font-mono font-bold text-sky-700">
                        {st.accession_number}
                      </p>
                      <p
                        title={st.study_instance_uid || ''}
                        className="max-w-[180px] truncate font-mono text-[10px] text-slate-400"
                      >
                        {st.study_instance_uid || 'No StudyInstanceUID'}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">
                        {st.patient_name}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {st.mrn}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <ModalityBadge modality={st.modality} />
                        <span className="font-medium text-slate-800">
                          {st.requested_procedure_description}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <OrderStatusBadge status={st.order_status} />
                        {st.report_status && (
                          <ReportStatusBadge
                            status={st.report_status}
                            critical={st.critical_finding_flag}
                          />
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <PacsTierBadge
                          tier={st.pacs_tier}
                          instanceCount={st.pacs_instance_count}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            inspectLiveStudyStatus(st.accession_number)
                          }
                          className="text-[11px] font-medium text-sky-700 hover:underline"
                        >
                          Probe Live Orthanc
                        </button>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <ViewerButtons
                        pacsTier={st.pacs_tier}
                        viewerUrls={st.viewer_urls}
                        showExplorer
                        compact
                      />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {!canTransfer ? (
                        <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-500">
                          <Lock className="h-3 w-3" />
                          Read-only
                        </span>
                      ) : st.pacs_tier === 'ACTIVE' ? (
                        <button
                          type="button"
                          disabled={transferringId === st.record_id}
                          onClick={() => handleVerifiedMove(st, 'ARCHIVE')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-700 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-violet-800 disabled:opacity-50"
                        >
                          <Archive className="h-3.5 w-3.5" />
                          {transferringId === st.record_id
                            ? 'Moving…'
                            : 'Move to Archive'}
                        </button>
                      ) : st.pacs_tier === 'ARCHIVE' ? (
                        <button
                          type="button"
                          disabled={transferringId === st.record_id}
                          onClick={() => handleVerifiedMove(st, 'ACTIVE')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-700 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-cyan-800 disabled:opacity-50"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                          {transferringId === st.record_id
                            ? 'Restoring…'
                            : 'Restore to Active'}
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          No study
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* PACS / Archive / Webhook Audit Logs */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-bold text-slate-900">
              PACS, Archive & Webhook Audit Log
            </h2>
          </div>
          <span className="text-xs text-slate-500">
            Latest {auditLogs.length} PACS/MWL events
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
            <thead className="bg-slate-50/70 text-[11px] font-bold uppercase text-slate-500">
              <tr>
                <SortableHeader
                  label="Event"
                  columnKey="event"
                  activeKey={auditSortKey}
                  direction={auditSortDir}
                  onSort={onSortAudit}
                  className="px-4 py-2.5"
                />
                <SortableHeader
                  label="Accession / Record"
                  columnKey="accession"
                  activeKey={auditSortKey}
                  direction={auditSortDir}
                  onSort={onSortAudit}
                  className="px-4 py-2.5"
                />
                <SortableHeader
                  label="Tier Flow"
                  columnKey="tier"
                  activeKey={auditSortKey}
                  direction={auditSortDir}
                  onSort={onSortAudit}
                  className="px-4 py-2.5"
                />
                <SortableHeader
                  label="Details"
                  columnKey="details"
                  activeKey={auditSortKey}
                  direction={auditSortDir}
                  onSort={onSortAudit}
                  className="px-4 py-2.5"
                />
                <SortableHeader
                  label="Actor"
                  columnKey="actor"
                  activeKey={auditSortKey}
                  direction={auditSortDir}
                  onSort={onSortAudit}
                  className="px-4 py-2.5"
                />
                <SortableHeader
                  label="Timestamp"
                  columnKey="timestamp"
                  activeKey={auditSortKey}
                  direction={auditSortDir}
                  onSort={onSortAudit}
                  align="right"
                  className="px-4 py-2.5 text-right"
                />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-slate-400"
                  >
                    <Activity className="mx-auto mb-1 h-4 w-4 text-slate-300" />
                    No PACS transfer or webhook audit events recorded yet.
                  </td>
                </tr>
              ) : (
                sortedAuditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono font-bold text-slate-800">
                      {log.event_type}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-slate-600">
                      {log.accession_number || log.record_id || '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono">
                      {log.source_tier || log.target_tier ? (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-800">
                          {log.source_tier || '—'} → {log.target_tier || '—'}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="max-w-md truncate px-4 py-2.5 text-slate-600">
                      {log.details || '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                      {log.actor_username || 'system'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right text-slate-400">
                      {formatDateTime(log.created_at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
