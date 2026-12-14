'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  CheckCircle2,
  FileText,
  RefreshCw,
  Save,
  Search,
  Sparkles,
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
  RadiologyOrderWithContext,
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
  const [saving, setSaving] = useState(false);
  const [transferring, setTransferring] = useState(false);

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
      }
    } finally {
      setLoading(false);
    }
  }, [statusFilter, criticalOnly, modality, search]);

  useEffect(() => {
    const t = setTimeout(loadReports, 180);
    return () => clearTimeout(t);
  }, [loadReports]);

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
    } else {
      const r = selected.report;
      setClinicalHistory(r.clinical_history || r.clinical_indication || '');
      setTechnique(r.technique || '');
      setFindings(r.findings || '');
      setImpression(r.impression || '');
      setCriticalFlag(Boolean(r.critical_finding_flag));
    }
  }, [selected]);

  const canSign =
    currentUser?.role === 'RADIOLOGIST' || currentUser?.role === 'ADMIN';

  async function saveReport(targetStatus: ReportStatus) {
    if (!selected) return;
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
      await loadReports();
    } finally {
      setSaving(false);
    }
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

  const activeCase = selected
    ? selected.kind === 'pending'
      ? selected.order
      : selected.report
    : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Radiologist Reporting Workstation
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Dictate structured reports, toggle critical findings, launch
            PersistentVision/OHIF viewers, and sign off Final reports
          </p>
        </div>
        <button
          type="button"
          onClick={loadReports}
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
            setStatusFilter('ALL');
            setCriticalOnly(false);
          }}
          className={`rounded-xl border p-3 text-left transition ${
            statusFilter === 'ALL' && !criticalOnly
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

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search accession, report ID, MRN, patient…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
          />
        </div>
        <select
          value={modality}
          onChange={(e) => setModality(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium"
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
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium"
        >
          <option value="ALL">All Report States</option>
          <option value="Pending">Pending Read</option>
          <option value="Draft">Draft</option>
          <option value="Preliminary">Preliminary</option>
          <option value="Final">Final</option>
        </select>
      </div>

      {/* Split Reading Workstation */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left: Reading Worklist */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm xl:col-span-5">
          <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700">
            Reading Queue ({pendingOrders.length} pending · {reports.length}{' '}
            reports)
          </div>
          <div className="max-h-[720px] divide-y divide-slate-100 overflow-y-auto">
            {pendingOrders.map((ord) => {
              const active =
                selected?.kind === 'pending' &&
                selected.order.record_id === ord.record_id;
              return (
                <div
                  key={`pending-${ord.record_id}`}
                  onClick={() => setSelected({ kind: 'pending', order: ord })}
                  className={`cursor-pointer p-3.5 transition ${
                    active
                      ? 'border-l-4 border-l-sky-600 bg-sky-50/70'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ModalityBadge modality={ord.modality} />
                      <PriorityBadge priority={ord.priority} />
                      <ReportStatusBadge status="Pending" />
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
                  <p className="text-xs text-slate-700">
                    {ord.requested_procedure_description}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                    ACC: {ord.accession_number}
                  </p>
                </div>
              );
            })}

            {reports.map((rep) => {
              const active =
                selected?.kind === 'report' &&
                selected.report.report_id === rep.report_id;
              return (
                <div
                  key={rep.report_id}
                  onClick={() => setSelected({ kind: 'report', report: rep })}
                  className={`cursor-pointer p-3.5 transition ${
                    active
                      ? 'border-l-4 border-l-sky-600 bg-sky-50/70'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ModalityBadge modality={rep.modality} />
                      <PriorityBadge priority={rep.priority} />
                      <ReportStatusBadge
                        status={rep.report_status}
                        critical={rep.critical_finding_flag}
                      />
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
                  <p className="text-xs text-slate-700">
                    {rep.requested_procedure_description}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                    {rep.report_id} · ACC: {rep.accession_number}
                  </p>
                </div>
              );
            })}

            {!loading && pendingOrders.length === 0 && reports.length === 0 && (
              <div className="p-8 text-center text-sm text-slate-400">
                No studies match the selected filters.
              </div>
            )}
          </div>
        </div>

        {/* Right: Structured Report Editor */}
        <div className="xl:col-span-7">
          {selected && activeCase ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ModalityBadge modality={activeCase.modality} />
                    <span className="font-mono text-xs font-bold text-sky-700">
                      ACC: {activeCase.accession_number}
                    </span>
                    <PacsTierBadge
                      tier={activeCase.pacs_tier}
                      instanceCount={activeCase.pacs_instance_count}
                    />
                    <AllergyBadge allergy={activeCase.allergy_status} />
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

                <div className="flex flex-wrap items-center gap-2">
                  <ViewerButtons
                    pacsTier={activeCase.pacs_tier}
                    viewerUrls={activeCase.viewer_urls}
                    showExplorer
                    compact
                  />
                  {canSign && activeCase.pacs_tier === 'ACTIVE' && (
                    <button
                      type="button"
                      disabled={transferring}
                      onClick={() => handlePacsTransfer('ARCHIVE')}
                      className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-800 hover:bg-violet-100"
                    >
                      <Archive className="h-3 w-3" />
                      Archive
                    </button>
                  )}
                  {canSign && activeCase.pacs_tier === 'ARCHIVE' && (
                    <button
                      type="button"
                      disabled={transferring}
                      onClick={() => handlePacsTransfer('ACTIVE')}
                      className="inline-flex items-center gap-1 rounded-md border border-cyan-200 bg-cyan-50 px-2.5 py-1 text-[11px] font-semibold text-cyan-800 hover:bg-cyan-100"
                    >
                      <ArchiveRestore className="h-3 w-3" />
                      Restore
                    </button>
                  )}
                </div>
              </div>

              {!canSign && (
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Read-only clinical view ({currentUser?.role}). Report
                  dictation and sign-off are restricted to Radiologists &
                  Admins.
                </div>
              )}

              {/* Modality Templates */}
              {canSign && (
                <div className="mt-4 flex flex-wrap items-center gap-1.5">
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
              <div className="mt-4 space-y-3.5 text-xs">
                <div>
                  <label className="mb-1 block font-bold uppercase tracking-wider text-slate-600">
                    Clinical History / Indication
                  </label>
                  <textarea
                    rows={2}
                    disabled={!canSign}
                    value={clinicalHistory}
                    onChange={(e) => setClinicalHistory(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 p-2.5 text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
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
                    className="w-full rounded-lg border border-slate-300 p-2.5 text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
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
                    className="w-full rounded-lg border border-slate-300 p-2.5 text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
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
                    className="w-full rounded-lg border border-slate-300 p-2.5 font-medium text-slate-900 focus:border-sky-600 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <label
                  className={`flex items-center justify-between rounded-xl border p-3 ${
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
                <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                  <span className="text-[11px] text-slate-500">
                    Signing as:{' '}
                    <strong>{currentUser?.full_name}</strong> (
                    {currentUser?.provider_or_tech_id || 'RAD-901'})
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => saveReport('Draft')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Save Draft
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => saveReport('Preliminary')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-700 disabled:opacity-50"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Sign Preliminary
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => saveReport('Final')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Sign Final Report
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-400">
              Select a pending study or report from the queue to view images and
              dictate.
            </div>
          )}
        </div>
      </div>

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
