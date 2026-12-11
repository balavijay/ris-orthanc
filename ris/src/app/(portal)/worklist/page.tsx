'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Play,
  RefreshCw,
  ScanLine,
  Search,
  ShieldAlert,
} from 'lucide-react';
import {
  AllergyBadge,
  ModalityBadge,
  OrderStatusBadge,
  PacsTierBadge,
  PregnancyBadge,
  PriorityBadge,
  formatDateTime,
} from '@/components/ClinicalBadges';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import type { RadiologyOrderWithContext, SessionUser } from '@/lib/types';

export default function WorklistPage() {
  const [worklist, setWorklist] = useState<RadiologyOrderWithContext[]>([]);
  const [aeTitles, setAeTitles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  const [modality, setModality] = useState('ALL');
  const [aeTitle, setAeTitle] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  const [search, setSearch] = useState('');

  const [selected, setSelected] = useState<RadiologyOrderWithContext | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);

  // Safety screening editable state
  const [allergyStatus, setAllergyStatus] = useState('');
  const [contrastRx, setContrastRx] = useState('');
  const [pregnancyStatus, setPregnancyStatus] = useState('');
  const [accessibilityNeeds, setAccessibilityNeeds] = useState('');
  const [transportMode, setTransportMode] = useState('');
  const [verifiedCheck, setVerifiedCheck] = useState(false);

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

  const loadWorklist = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (modality !== 'ALL') qs.set('modality', modality);
      if (aeTitle !== 'ALL') qs.set('aeTitle', aeTitle);
      if (status !== 'ALL') qs.set('status', status);
      if (search.trim()) qs.set('search', search.trim());
      const res = await fetch(`/api/worklist?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        const list: RadiologyOrderWithContext[] = json.worklist || [];
        setWorklist(list);
        setAeTitles(json.aeTitles || []);
        setSelected((prev) => {
          if (!prev) return list[0] || null;
          return list.find((item) => item.record_id === prev.record_id) || list[0] || null;
        });
      }
    } finally {
      setLoading(false);
    }
  }, [modality, aeTitle, status, search]);

  useEffect(() => {
    const t = setTimeout(loadWorklist, 180);
    return () => clearTimeout(t);
  }, [loadWorklist]);

  useEffect(() => {
    if (!selected) return;
    setAllergyStatus(selected.allergy_status || 'NKDA');
    setContrastRx(selected.contrast_reaction_history || 'None');
    setPregnancyStatus(selected.pregnancy_screening_status || 'N/A');
    setAccessibilityNeeds(selected.accessibility_needs || 'None');
    setTransportMode(selected.transport_mode || 'Ambulatory');
    setVerifiedCheck(false);
  }, [selected]);

  const canOperate =
    currentUser?.role === 'TECHNOLOGIST' || currentUser?.role === 'ADMIN';

  async function executeAction(action: 'START' | 'COMPLETE' | 'SCREENING_ONLY') {
    if (!selected) return;
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/worklist/${encodeURIComponent(selected.record_id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            technologist_id: currentUser?.provider_or_tech_id || 'TECH-802',
            allergy_status: allergyStatus,
            contrast_reaction_history: contrastRx,
            pregnancy_screening_status: pregnancyStatus,
            accessibility_needs: accessibilityNeeds,
            transport_mode: transportMode,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Worklist action failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }

      const label =
        action === 'START'
          ? 'Exam Started (SPS: STARTED)'
          : action === 'COMPLETE'
            ? 'Exam Completed (SPS: COMPLETED)'
            : 'Safety Screening Verified';
      pushToast({
        type: 'success',
        title: `${label} — ${selected.accession_number}`,
        description:
          json.mwlSync?.message ||
          `Logged by ${currentUser?.provider_or_tech_id || currentUser?.username}`,
      });
      await loadWorklist();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Modality Worklist (MWL) & Exam Execution
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Filter scheduled DICOM steps by scanner AE Title, verify patient
            safety screening, and log exam timestamps
          </p>
        </div>
        <button
          type="button"
          onClick={loadWorklist}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh MWL
        </button>
      </div>

      {!canOperate && currentUser && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900">
          Viewing in read-only mode as <strong>{currentUser.role}</strong>.
          Only Technologists and Admins can start/complete exams.
        </div>
      )}

      {/* Filter Bar */}
      <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm sm:grid-cols-2 lg:grid-cols-5">
        <div className="relative lg:col-span-2">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search accession, MRN, patient, AE Title…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
          />
        </div>
        <select
          value={modality}
          onChange={(e) => setModality(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700"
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
          value={aeTitle}
          onChange={(e) => setAeTitle(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs font-medium text-slate-700"
        >
          <option value="ALL">All AE Titles</option>
          {aeTitles.map((ae) => (
            <option key={ae} value={ae}>
              {ae}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700"
        >
          <option value="ALL">Active Queue (All)</option>
          <option value="Scheduled">Scheduled</option>
          <option value="In Progress">In Progress</option>
          <option value="Completed">Completed</option>
        </select>
      </div>

      {/* Split Pane: Queue Table + Safety/Execution Panel */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm xl:col-span-7">
          <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-600">
            Modality Worklist Queue ({worklist.length} steps)
          </div>
          <div className="max-h-[680px] divide-y divide-slate-100 overflow-y-auto">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-400">
                Loading Modality Worklist…
              </div>
            ) : worklist.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                No worklist items match the current filters.
              </div>
            ) : (
              worklist.map((item) => {
                const isSelected = selected?.record_id === item.record_id;
                return (
                  <div
                    key={item.record_id}
                    onClick={() => setSelected(item)}
                    className={`cursor-pointer p-4 transition ${
                      isSelected
                        ? 'border-l-4 border-l-sky-600 bg-sky-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <ModalityBadge modality={item.modality} />
                          <span className="font-mono text-xs font-bold text-slate-900">
                            {item.scheduled_station_ae_title || 'UNASSIGNED_AE'}
                          </span>
                          <PriorityBadge priority={item.priority} />
                          <OrderStatusBadge status={item.order_status} />
                        </div>
                        <p className="mt-1.5 text-sm font-bold text-slate-900">
                          {item.patient_name}{' '}
                          <span className="font-mono text-xs font-normal text-slate-500">
                            ({item.mrn})
                          </span>
                        </p>
                        <p className="text-xs text-slate-700">
                          {item.requested_procedure_description} ·{' '}
                          <span className="font-mono text-slate-500">
                            {item.accession_number}
                          </span>
                        </p>
                      </div>
                      <div className="text-right text-[11px] text-slate-500">
                        <p className="font-semibold text-slate-700">
                          SPS: {item.sps_status || 'SCHEDULED'}
                        </p>
                        <p>{formatDateTime(item.scheduled_date_time)}</p>
                        <p>{item.scheduled_location}</p>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <AllergyBadge
                          allergy={item.allergy_status}
                          contrastReaction={item.contrast_reaction_history}
                        />
                        <PregnancyBadge
                          status={item.pregnancy_screening_status}
                        />
                      </div>
                      <PacsTierBadge
                        tier={item.pacs_tier}
                        instanceCount={item.pacs_instance_count}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Safety Screening & Exam Execution */}
        <div className="xl:col-span-5">
          {selected ? (
            <div className="sticky top-20 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="border-b border-slate-100 pb-4">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-sky-700">
                    <ScanLine className="h-4 w-4" />
                    {selected.scheduled_station_ae_title || 'AE_UNASSIGNED'} ·{' '}
                    {selected.accession_number}
                  </span>
                  <OrderStatusBadge status={selected.order_status} />
                </div>
                <h2 className="mt-1.5 text-base font-bold text-slate-900">
                  {selected.requested_procedure_description}
                </h2>
                <p className="text-xs text-slate-600">
                  {selected.patient_name} · MRN: {selected.mrn} · Protocol:{' '}
                  <span className="font-mono">
                    {selected.protocol_name || 'STANDARD'}
                  </span>
                </p>
                {selected.clinical_indication && (
                  <p className="mt-2 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-700">
                    <strong>Indication:</strong> {selected.clinical_indication}
                  </p>
                )}
              </div>

              {/* Execution Timestamps */}
              <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-lg bg-slate-50 p-3 text-xs">
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Performed Start
                  </p>
                  <p className="mt-0.5 font-medium text-slate-800">
                    {formatDateTime(selected.performed_start_date_time)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Performed End
                  </p>
                  <p className="mt-0.5 font-medium text-slate-800">
                    {formatDateTime(selected.performed_end_date_time)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Technologist ID
                  </p>
                  <p className="mt-0.5 font-mono font-semibold text-slate-800">
                    {selected.technologist_id || 'Unassigned'}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Contrast Planned
                  </p>
                  <p className="mt-0.5 font-semibold text-slate-800">
                    {selected.contrast_planned === 'Y'
                      ? 'YES — Verify Allergy & Renal'
                      : 'No Contrast'}
                  </p>
                </div>
              </div>

              {/* Safety Screening Checklist */}
              <div className="mt-4 space-y-3 text-xs">
                <h3 className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-slate-700">
                  <ShieldAlert className="h-4 w-4 text-amber-600" />
                  Pre-Scan Safety Screening Checklist
                </h3>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-semibold text-slate-600">
                      Allergy Status
                    </label>
                    <input
                      value={allergyStatus}
                      onChange={(e) => setAllergyStatus(e.target.value)}
                      disabled={!canOperate}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-slate-600">
                      Contrast Reaction History
                    </label>
                    <input
                      value={contrastRx}
                      onChange={(e) => setContrastRx(e.target.value)}
                      disabled={!canOperate}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-slate-600">
                      Pregnancy Screening
                    </label>
                    <select
                      value={pregnancyStatus}
                      onChange={(e) => setPregnancyStatus(e.target.value)}
                      disabled={!canOperate}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    >
                      <option value="N/A">N/A</option>
                      <option value="Negative">Negative</option>
                      <option value="Pending">Pending</option>
                      <option value="Positive">Positive</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-slate-600">
                      Transport Mode
                    </label>
                    <input
                      value={transportMode}
                      onChange={(e) => setTransportMode(e.target.value)}
                      disabled={!canOperate}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block font-semibold text-slate-600">
                    Accessibility / Special Needs
                  </label>
                  <input
                    value={accessibilityNeeds}
                    onChange={(e) => setAccessibilityNeeds(e.target.value)}
                    disabled={!canOperate}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                </div>

                <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={verifiedCheck}
                    onChange={(e) => setVerifiedCheck(e.target.checked)}
                    disabled={!canOperate}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600"
                  />
                  Patient identity (2 identifiers), laterality, and contrast/MRI
                  safety verified prior to scan
                </label>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  disabled={!canOperate || submitting}
                  onClick={() => executeAction('SCREENING_ONLY')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <ClipboardCheck className="h-3.5 w-3.5" />
                  Save Screening
                </button>

                <button
                  type="button"
                  disabled={
                    !canOperate ||
                    submitting ||
                    selected.order_status === 'Completed' ||
                    selected.order_status === 'Cancelled'
                  }
                  onClick={() => executeAction('START')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  Start Exam (STARTED)
                </button>

                <button
                  type="button"
                  disabled={
                    !canOperate ||
                    submitting ||
                    selected.order_status === 'Cancelled'
                  }
                  onClick={() => executeAction('COMPLETE')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Complete Exam (COMPLETED)
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-400">
              Select a worklist step on the left to verify safety screening and
              start/complete the exam.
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
