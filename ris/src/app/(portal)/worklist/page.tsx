'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  FileUp,
  Gauge,
  HardDrive,
  Play,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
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
import type {
  AcquireCheckAgentHealth,
  AcquireCheckRecord,
  AiScheduleAuditTraceEntry,
  RadiologyOrderWithContext,
  SessionUser,
} from '@/lib/types';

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

function AcquireWorklistPills({
  acquireCheck,
}: {
  acquireCheck?: AcquireCheckRecord | null;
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
  const hasProtocol = Boolean(
    acquireCheck.recommended_protocol_id ||
      payload?.protocol_support?.recommended_protocol_id
  );

  return (
    <>
      {qcResult ? (
        <span
          className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ring-1 ${
            qcResult === 'PASS'
              ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
              : qcResult === 'WARN'
                ? 'bg-amber-50 text-amber-800 ring-amber-300'
                : 'bg-rose-100 text-rose-800 ring-rose-300'
          }`}
        >
          QC {qcResult}
        </span>
      ) : hasProtocol ? (
        <span className="inline-flex items-center rounded-md bg-purple-50 px-1.5 py-0.5 text-[10px] font-bold text-purple-800 ring-1 ring-purple-200">
          Protocol Ready
        </span>
      ) : null}
      {doseAlert && (
        <span className="inline-flex items-center rounded-md bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 ring-1 ring-rose-300">
          Dose Alert
        </span>
      )}
      {repeatReq && (
        <span className="inline-flex items-center rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300">
          Repeat Req
        </span>
      )}
    </>
  );
}

function WorklistStatusBadge({ status }: { status: string | null | undefined }) {
  if ((status || '').trim() === 'Arrived') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-300">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        Arrived
      </span>
    );
  }
  return <OrderStatusBadge status={status} />;
}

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

  // Project 5 Acquire & Check Agent state
  const [agentHealth, setAgentHealth] =
    useState<AcquireCheckAgentHealth | null>(null);
  const [aiProtocolLoading, setAiProtocolLoading] = useState(false);
  const [aiCheckLoading, setAiCheckLoading] = useState(false);
  const [aiSignoffLoading, setAiSignoffLoading] = useState<
    'sign_off' | 'request_repeat' | 'approve_protocol' | 'escalate' | null
  >(null);
  const [qcModalRecord, setQcModalRecord] = useState<AcquireCheckRecord | null>(
    null
  );
  const [signoffNotes, setSignoffNotes] = useState('');
  const [auditTraceOpen, setAuditTraceOpen] = useState(false);
  const [autoRunAiCheck, setAutoRunAiCheck] = useState(true);

  // Safety screening editable state
  const [allergyStatus, setAllergyStatus] = useState('');
  const [contrastRx, setContrastRx] = useState('');
  const [pregnancyStatus, setPregnancyStatus] = useState('');
  const [accessibilityNeeds, setAccessibilityNeeds] = useState('');
  const [transportMode, setTransportMode] = useState('');
  const [verifiedCheck, setVerifiedCheck] = useState(false);

  // Complete Exam modal & acquisition inputs
  const [completeModalOpen, setCompleteModalOpen] = useState(false);
  const [techImagesAcquired, setTechImagesAcquired] = useState('');
  const [techContrastUsed, setTechContrastUsed] = useState('No');
  const [techDoseDlp, setTechDoseDlp] = useState('');
  const [techNotes, setTechNotes] = useState('');
  const [dicomFiles, setDicomFiles] = useState<File[]>([]);
  const [imagesManualEdit, setImagesManualEdit] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploadStage, setUploadStage] = useState<
    'idle' | 'uploading' | 'completing'
  >('idle');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
        if (json.agentHealth) {
          setAgentHealth(json.agentHealth as AcquireCheckAgentHealth);
        }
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
    setTechImagesAcquired(
      selected.tech_images_acquired !== null &&
        selected.tech_images_acquired !== undefined
        ? String(selected.tech_images_acquired)
        : ''
    );
    setTechContrastUsed(
      selected.tech_contrast_used ||
        (selected.contrast_planned === 'Y' ? 'Yes' : 'No')
    );
    setTechDoseDlp(selected.tech_dose_dlp || '');
    setTechNotes(selected.tech_notes || '');
    setDicomFiles([]);
    setImagesManualEdit(false);
    setIsDraggingFiles(false);
    setUploadStage('idle');
  }, [selected]);

  function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function closeCompleteModal() {
    if (submitting) return;
    setCompleteModalOpen(false);
    setDicomFiles([]);
    setImagesManualEdit(false);
    setIsDraggingFiles(false);
    setUploadStage('idle');
  }

  function addDicomFiles(incoming: FileList | File[]) {
    const arr = Array.from(incoming || []);
    if (arr.length === 0) return;
    const seen = new Set(
      dicomFiles.map((f) => `${f.name}-${f.size}-${f.lastModified}`)
    );
    const next = [...dicomFiles];
    for (const file of arr) {
      const key = `${file.name}-${file.size}-${file.lastModified}`;
      if (!seen.has(key)) {
        seen.add(key);
        next.push(file);
      }
    }
    setDicomFiles(next);
    if (!imagesManualEdit) {
      setTechImagesAcquired(String(next.length));
    }
  }

  function removeDicomFile(index: number) {
    const next = dicomFiles.filter((_, idx) => idx !== index);
    setDicomFiles(next);
    if (!imagesManualEdit) {
      setTechImagesAcquired(
        next.length > 0
          ? String(next.length)
          : selected?.tech_images_acquired != null
            ? String(selected.tech_images_acquired)
            : ''
      );
    }
  }

  function clearDicomFiles() {
    setDicomFiles([]);
    if (!imagesManualEdit) {
      setTechImagesAcquired(
        selected?.tech_images_acquired != null
          ? String(selected.tech_images_acquired)
          : ''
      );
    }
  }

  const canOperate =
    currentUser?.role === 'TECHNOLOGIST' || currentUser?.role === 'ADMIN';
  const canAcquireAi =
    currentUser?.role === 'TECHNOLOGIST' ||
    currentUser?.role === 'RADIOLOGIST' ||
    currentUser?.role === 'ADMIN';
  const canApproveProtocol =
    currentUser?.role === 'RADIOLOGIST' || currentUser?.role === 'ADMIN';

  function openCompleteModal() {
    setAutoRunAiCheck(Boolean(agentHealth?.online));
    setCompleteModalOpen(true);
  }

  function openQcReviewModal(record: AcquireCheckRecord | null | undefined) {
    if (!record) return;
    setQcModalRecord(record);
    setSignoffNotes('');
    setAuditTraceOpen(false);
  }

  async function handleAiProtocolCheck() {
    if (!selected || !canAcquireAi) return;
    setAiProtocolLoading(true);
    try {
      const res = await fetch('/api/worklist/ai-protocol', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: selected.record_id,
          station_ae: selected.scheduled_station_ae_title || undefined,
        }),
      });
      const json = await res.json();
      if (json.agentHealth) {
        setAgentHealth(json.agentHealth as AcquireCheckAgentHealth);
      }
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: json.offline
            ? 'Acquire & Check Agent Offline (:8091)'
            : 'AI Protocol Check failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      const ac = json.acquireCheck as AcquireCheckRecord;
      const proto = ac.payload?.protocol_support;
      pushToast({
        type: 'success',
        title: `AI Protocol Ready — ${selected.accession_number}`,
        description: `${proto?.recommended_protocol_id || ac.recommended_protocol_id || 'Protocol'} · ${
          proto?.recommended_protocol_name || ac.recommended_protocol_name || ''
        }`,
      });
      await loadWorklist();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'AI Protocol Check failed',
        description:
          err instanceof Error ? err.message : 'Unable to reach /api/worklist/ai-protocol',
      });
    } finally {
      setAiProtocolLoading(false);
    }
  }

  async function handleRunAiCheck(overrides?: {
    images_acquired?: number | null;
    contrast_used?: string;
    dose_text?: string;
    tech_notes?: string;
    mpps_status?: string;
  }) {
    if (!selected || !canAcquireAi) return;
    setAiCheckLoading(true);
    try {
      const res = await fetch('/api/worklist/ai-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: selected.record_id,
          ...(overrides ?? {}),
        }),
      });
      const json = await res.json();
      if (json.agentHealth) {
        setAgentHealth(json.agentHealth as AcquireCheckAgentHealth);
      }
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: json.offline
            ? 'Acquire & Check Agent Offline (:8091)'
            : 'AI QC & Dose Check failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }
      const ac = json.acquireCheck as AcquireCheckRecord;
      const qcRes = ac.qc_result || ac.payload?.acquisition_qc?.result || 'DONE';
      pushToast({
        type: ac.dose_alert === 1 || qcRes === 'FAIL' ? 'error' : 'success',
        title: `AI QC ${qcRes} — ${selected.accession_number}`,
        description: `${
          ac.dose_alert === 1 ? 'Dose Alert triggered · ' : ''
        }Review acquisition QC & dose stewardship in modal.`,
      });
      await loadWorklist();
      openQcReviewModal(ac);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'AI QC & Dose Check failed',
        description:
          err instanceof Error ? err.message : 'Unable to reach /api/worklist/ai-check',
      });
    } finally {
      setAiCheckLoading(false);
    }
  }

  async function handleAiSignoff(
    recordId: string,
    decision: 'sign_off' | 'request_repeat' | 'approve_protocol' | 'escalate'
  ) {
    if (!canAcquireAi) return;
    setAiSignoffLoading(decision);
    try {
      const res = await fetch('/api/worklist/ai-signoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: recordId,
          decision,
          notes: signoffNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title:
            res.status === 403
              ? 'Permission Denied (403)'
              : 'AI Sign-Off Action Failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }

      const updatedAc = json.acquireCheck as AcquireCheckRecord;
      if (qcModalRecord && qcModalRecord.record_id === recordId) {
        setQcModalRecord(updatedAc);
      }

      const labelMap: Record<typeof decision, string> = {
        sign_off: 'Signed Off & Released to Reading',
        request_repeat: 'Repeat Scan Requested (Order Returned to In Progress)',
        approve_protocol: 'Protocol Approved',
        escalate: 'Acquisition Escalated for Physics/Radiologist Review',
      };

      pushToast({
        type: decision === 'request_repeat' || decision === 'escalate' ? 'info' : 'success',
        title: `${labelMap[decision]} — ${updatedAc.accession_number}`,
        description: `Status: ${updatedAc.status}`,
      });
      setSignoffNotes('');
      await loadWorklist();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'AI Sign-Off Request Failed',
        description:
          err instanceof Error ? err.message : 'Unable to reach /api/worklist/ai-signoff',
      });
    } finally {
      setAiSignoffLoading(null);
    }
  }

  async function executeAction(
    action: 'START' | 'COMPLETE' | 'SCREENING_ONLY',
    completionPayload?: {
      tech_images_acquired: number | null;
      tech_contrast_used: string;
      tech_dose_dlp: string;
      tech_notes: string;
    }
  ): Promise<boolean> {
    if (!selected) return false;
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
            ...(completionPayload ?? {}),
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
        return false;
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
      if (action === 'COMPLETE') {
        setCompleteModalOpen(false);
      }
      await loadWorklist();
      return true;
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteExam(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;

    const trimmedImages = techImagesAcquired.trim();
    const parsedImages = trimmedImages
      ? Number(trimmedImages)
      : dicomFiles.length > 0
        ? dicomFiles.length
        : null;
    const validImagesCount =
      parsedImages !== null && !Number.isNaN(parsedImages)
        ? parsedImages
        : null;

    setSubmitting(true);
    try {
      if (dicomFiles.length > 0) {
        setUploadStage('uploading');
        const fd = new FormData();
        for (const file of dicomFiles) {
          fd.append('files', file);
        }
        try {
          const uploadRes = await fetch(
            `/api/worklist/${encodeURIComponent(selected.record_id)}/upload-dicom`,
            {
              method: 'POST',
              body: fd,
            }
          );
          const uploadJson = await uploadRes.json().catch(() => null);
          if (!uploadRes.ok) {
            pushToast({
              type: 'error',
              title: `DICOM upload issue — ${selected.accession_number}`,
              description:
                uploadJson?.error || `HTTP ${uploadRes.status} (exam will still be completed)`,
            });
          } else if (uploadJson?.uploadResult) {
            const ur = uploadJson.uploadResult as {
              totalFiles: number;
              active: {
                online: boolean;
                storedCount: number;
                failedCount: number;
                errors: string[];
              };
              archive: {
                online: boolean;
                storedCount: number;
                failedCount: number;
                errors: string[];
              };
            };
            const activeStatus = ur.active.online
              ? `${ur.active.storedCount}/${ur.totalFiles} stored`
              : `OFFLINE (${ur.active.storedCount}/${ur.totalFiles})`;
            const archiveStatus = ur.archive.online
              ? `${ur.archive.storedCount}/${ur.totalFiles} stored`
              : `OFFLINE (${ur.archive.storedCount}/${ur.totalFiles})`;
            const firstErr =
              ur.active.errors[0] || ur.archive.errors[0] || '';
            const allOk =
              ur.active.storedCount === ur.totalFiles &&
              ur.archive.storedCount === ur.totalFiles;

            pushToast({
              type: allOk ? 'success' : 'error',
              title: allOk
                ? `DICOMs stored in Active & Archive — ${selected.accession_number}`
                : `Partial PACS upload — ${selected.accession_number}`,
              description: `Orthanc Active (:8042): ${activeStatus} · Orthanc Archive (:8043): ${archiveStatus}${
                firstErr ? ` · ${firstErr}` : ''
              }`,
            });
          }
        } catch (err) {
          pushToast({
            type: 'error',
            title: `DICOM upload failed — ${selected.accession_number}`,
            description:
              err instanceof Error
                ? `${err.message} (completing exam in RIS)`
                : 'Network error uploading DICOMs (completing exam in RIS)',
          });
        }
      }

      setUploadStage('completing');
      const completed = await executeAction('COMPLETE', {
        tech_images_acquired: validImagesCount,
        tech_contrast_used: techContrastUsed,
        tech_dose_dlp: techDoseDlp.trim(),
        tech_notes: techNotes.trim(),
      });
      const doseTextSnap = techDoseDlp.trim();
      const notesSnap = techNotes.trim();
      const contrastSnap = techContrastUsed;
      setDicomFiles([]);
      setImagesManualEdit(false);

      if (completed && autoRunAiCheck) {
        await handleRunAiCheck({
          images_acquired: validImagesCount,
          contrast_used: contrastSnap,
          dose_text: doseTextSnap,
          tech_notes: notesSnap,
          mpps_status: 'COMPLETED',
        });
      }
    } finally {
      setUploadStage('idle');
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
        <div className="flex flex-wrap items-center gap-2">
          <span
            title={
              agentHealth?.online
                ? `Project 5 LangGraph Acquire & Check Agent (${agentHealth.url}) · LLM: ${agentHealth.llm_mode || 'rules_fallback'} (${agentHealth.llm_model || 'gpt-5'}) · Checkpointer: ${agentHealth.checkpointer || 'sqlite'} · Protocols: ${agentHealth.protocol_count ?? '—'}`
                : agentHealth?.error || 'Project 5 Acquire & Check Agent (:8091) is offline'
            }
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ${
              agentHealth?.online
                ? 'bg-purple-50 text-purple-900 ring-purple-300'
                : 'bg-amber-50 text-amber-800 ring-amber-300'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                agentHealth?.online
                  ? 'animate-pulse bg-emerald-500'
                  : 'bg-amber-500'
              }`}
            />
            <Bot className="h-3.5 w-3.5" />
            {agentHealth?.online
              ? agentHealth.llm_mode === 'openai'
                ? `OpenAI · ${agentHealth.llm_model || 'gpt-5'}`
                : `Rules Fallback · ${agentHealth.llm_model || 'gpt-5'} (no key)`
              : 'Agent Offline (:8091)'}
          </span>

          <button
            type="button"
            onClick={loadWorklist}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh MWL
          </button>
        </div>
      </div>

      {!canOperate && currentUser && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900">
          Exam execution is read-only for <strong>{currentUser.role}</strong>.
          Only Technologists and Admins can start/complete exams
          {canAcquireAi
            ? ' — you can run AI Protocol / QC Checks and approve protocols.'
            : '.'}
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
          <option value="Arrived">Arrived</option>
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
                          <WorklistStatusBadge status={item.order_status} />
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
                        <AcquireWorklistPills acquireCheck={item.acquire_check} />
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-sky-700">
                    <ScanLine className="h-4 w-4" />
                    {selected.scheduled_station_ae_title || 'AE_UNASSIGNED'} ·{' '}
                    {selected.accession_number}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {selected.pacs_instance_count > 0 && (
                      <PacsTierBadge
                        tier={selected.pacs_tier}
                        instanceCount={selected.pacs_instance_count}
                      />
                    )}
                    <WorklistStatusBadge status={selected.order_status} />
                  </div>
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
                {selected.arrived_date_time && (
                  <div className="col-span-2">
                    <p className="text-[10px] font-bold uppercase text-amber-600">
                      Patient Arrived At
                    </p>
                    <p className="mt-0.5 font-medium text-slate-800">
                      {formatDateTime(selected.arrived_date_time)}
                    </p>
                  </div>
                )}
              </div>

              {(selected.tech_images_acquired !== null ||
                selected.tech_contrast_used ||
                selected.tech_dose_dlp ||
                selected.tech_notes) && (
                <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/50 p-3 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                    Recorded Acquisition &amp; Tech Log
                  </p>
                  <div className="mt-1.5 grid grid-cols-3 gap-2 text-slate-800">
                    <div>
                      <span className="text-slate-500">Images:</span>{' '}
                      <strong className="font-mono">
                        {selected.tech_images_acquired ?? '—'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Contrast:</span>{' '}
                      <strong>{selected.tech_contrast_used || '—'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Dose/DLP:</span>{' '}
                      <strong className="font-mono">
                        {selected.tech_dose_dlp || '—'}
                      </strong>
                    </div>
                  </div>
                  {selected.tech_notes && (
                    <p className="mt-1.5 text-slate-700">
                      <span className="text-slate-500">Notes:</span>{' '}
                      {selected.tech_notes}
                    </p>
                  )}
                </div>
              )}

              {/* Purple AI Protocol Support Card */}
              <div className="mt-4 rounded-xl border border-purple-300 bg-purple-50/60 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-purple-700" />
                    <h3 className="font-bold text-purple-950">
                      AI Protocol Support
                    </h3>
                    {selected.acquire_check?.payload?.protocol_support
                      ?.radiologist_approval_required && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          selected.acquire_check.protocol_approval_status ===
                            'approved' ||
                          selected.acquire_check.payload.protocol_support
                            .approval_status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                            : 'bg-amber-100 text-amber-900 ring-1 ring-amber-300'
                        }`}
                      >
                        {selected.acquire_check.protocol_approval_status ===
                          'approved' ||
                        selected.acquire_check.payload.protocol_support
                          .approval_status === 'approved'
                          ? 'Protocol Approved'
                          : 'Radiologist Approval Required'}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!canAcquireAi || aiProtocolLoading}
                      onClick={handleAiProtocolCheck}
                      className="inline-flex items-center gap-1 rounded-lg bg-purple-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-purple-700 disabled:cursor-not-allowed disabled:bg-purple-200 disabled:text-purple-500"
                    >
                      <Sparkles
                        className={`h-3 w-3 ${aiProtocolLoading ? 'animate-spin' : ''}`}
                      />
                      {aiProtocolLoading ? 'Checking…' : 'AI Protocol Check'}
                    </button>
                    {selected.acquire_check?.payload?.protocol_support
                      ?.radiologist_approval_required &&
                      selected.acquire_check.protocol_approval_status !==
                        'approved' &&
                      selected.acquire_check.payload.protocol_support
                        .approval_status !== 'approved' && (
                        <button
                          type="button"
                          disabled={
                            !canApproveProtocol || aiSignoffLoading !== null
                          }
                          title={
                            canApproveProtocol
                              ? 'Approve deviated protocol (Radiologist / Admin)'
                              : 'Only Radiologist or Admin can approve deviated protocols'
                          }
                          onClick={() =>
                            handleAiSignoff(
                              selected.record_id,
                              'approve_protocol'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-400 bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-200 disabled:text-slate-500"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {aiSignoffLoading === 'approve_protocol'
                            ? 'Approving…'
                            : 'Approve Protocol'}
                        </button>
                      )}
                  </div>
                </div>

                {selected.acquire_check?.payload?.protocol_support ? (
                  <div className="mt-2.5 space-y-2 rounded-lg border border-purple-200 bg-white/90 p-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-[11px] font-bold text-purple-900">
                          {
                            selected.acquire_check.payload.protocol_support
                              .recommended_protocol_id
                          }{' '}
                          —{' '}
                          <span className="font-sans text-slate-900">
                            {
                              selected.acquire_check.payload.protocol_support
                                .recommended_protocol_name
                            }
                          </span>
                        </p>
                        {(selected.acquire_check.payload.protocol_support
                          .alternative_protocol_id ||
                          selected.acquire_check.payload.protocol_support
                            .alternative_protocol_name) && (
                          <p className="mt-0.5 text-[11px] text-slate-600">
                            Alternative:{' '}
                            <span className="font-mono font-semibold text-slate-800">
                              {
                                selected.acquire_check.payload.protocol_support
                                  .alternative_protocol_id
                              }
                            </span>{' '}
                            {
                              selected.acquire_check.payload.protocol_support
                                .alternative_protocol_name
                            }
                          </p>
                        )}
                      </div>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          selected.acquire_check.payload.protocol_support
                            .scanner_compatible
                            ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                            : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                        }`}
                      >
                        {selected.acquire_check.payload.protocol_support
                          .scanner_compatible
                          ? 'Scanner Compatible'
                          : 'Scanner Mismatch'}
                      </span>
                    </div>

                    {selected.acquire_check.payload.protocol_support.reason && (
                      <p className="text-[11px] text-slate-700">
                        {selected.acquire_check.payload.protocol_support.reason}
                      </p>
                    )}

                    {selected.acquire_check.payload.protocol_support.scanner_note && (
                      <p className="text-[11px] text-slate-500">
                        Scanner: {selected.acquire_check.payload.protocol_support.scanner_note}
                      </p>
                    )}

                    {selected.acquire_check.payload.protocol_support
                      .patient_adjustments?.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {selected.acquire_check.payload.protocol_support.patient_adjustments.map(
                          (adj, idx) => (
                            <span
                              key={idx}
                              className="rounded-md bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-900"
                            >
                              {adj}
                            </span>
                          )
                        )}
                      </div>
                    )}

                    {selected.acquire_check.payload.acquisition_qc && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-purple-100 pt-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <AcquireWorklistPills
                            acquireCheck={selected.acquire_check}
                          />
                          <span className="text-[10px] font-semibold text-slate-500">
                            Status: {selected.acquire_check.status}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            openQcReviewModal(selected.acquire_check)
                          }
                          className="font-semibold text-purple-700 underline hover:text-purple-900"
                        >
                          Open QC &amp; Dose Review
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11px] text-purple-800">
                    Run <strong>AI Protocol Check</strong> for pre-scan
                    protocol selection, patient factor adjustments, and scanner
                    compatibility verification.
                  </p>
                )}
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
                    (selected.order_status !== 'Scheduled' &&
                      selected.order_status !== 'Arrived')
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
                  onClick={openCompleteModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Complete Exam (COMPLETED)
                </button>

                <button
                  type="button"
                  disabled={
                    !canAcquireAi ||
                    submitting ||
                    aiCheckLoading ||
                    selected.order_status === 'Cancelled'
                  }
                  onClick={() => handleRunAiCheck()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-purple-700 disabled:cursor-not-allowed disabled:bg-purple-200 disabled:text-purple-500"
                >
                  <Sparkles
                    className={`h-3.5 w-3.5 ${aiCheckLoading ? 'animate-spin' : ''}`}
                  />
                  {aiCheckLoading ? 'Running AI Check…' : 'Run AI QC & Dose Check'}
                </button>

                {selected.acquire_check?.payload?.acquisition_qc && (
                  <button
                    type="button"
                    onClick={() => openQcReviewModal(selected.acquire_check)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-purple-300 bg-purple-50 px-3 py-2 text-xs font-semibold text-purple-900 hover:bg-purple-100"
                  >
                    <Gauge className="h-3.5 w-3.5" />
                    View AI QC Review
                  </button>
                )}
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

      {/* Complete Exam Acquisition Modal */}
      {completeModalOpen && selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Complete Exam — {selected.accession_number}
                </h2>
                <p className="text-xs text-slate-500">
                  {selected.patient_name} · {selected.requested_procedure_description}
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={closeCompleteModal}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCompleteExam} className="space-y-3.5 text-xs">
              {/* Multi-DICOM Dual-Orthanc Upload Zone */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                    <HardDrive className="h-3.5 w-3.5 text-sky-600" />
                    DICOM Images Upload (Optional)
                  </label>
                  <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200">
                    Synced to Orthanc Active + Archive
                  </span>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".dcm,.dicom,.ima,application/dicom"
                  onChange={(e) => {
                    if (e.target.files) addDicomFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />

                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => !submitting && fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (!submitting) fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!submitting) setIsDraggingFiles(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    setIsDraggingFiles(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingFiles(false);
                    if (!submitting && e.dataTransfer.files?.length) {
                      addDicomFiles(e.dataTransfer.files);
                    }
                  }}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed px-3 py-4 text-center transition ${
                    isDraggingFiles
                      ? 'border-sky-500 bg-sky-50'
                      : 'border-slate-300 bg-white hover:border-sky-400 hover:bg-sky-50/40'
                  } ${submitting ? 'pointer-events-none opacity-60' : ''}`}
                >
                  <FileUp className="mb-1.5 h-6 w-6 text-sky-600" />
                  <p className="font-semibold text-slate-700">
                    Click to select or drag &amp; drop multiple <code className="font-mono">.dcm</code> files
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Tags ({selected.mrn}, {selected.accession_number}) are stamped automatically &amp; stored in both Orthanc Active (:8042) &amp; Archive (:8043).
                  </p>
                </div>

                {dicomFiles.length > 0 && (
                  <div className="mt-2.5 rounded-lg border border-slate-200 bg-white">
                    <div className="flex items-center justify-between border-b border-slate-100 px-2.5 py-1.5 text-[11px]">
                      <span className="font-semibold text-slate-700">
                        {dicomFiles.length} DICOM file{dicomFiles.length === 1 ? '' : 's'} queued
                      </span>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={clearDicomFiles}
                        className="font-semibold text-red-600 hover:text-red-700 disabled:opacity-40"
                      >
                        Clear all
                      </button>
                    </div>
                    <ul className="max-h-32 divide-y divide-slate-100 overflow-y-auto">
                      {dicomFiles.map((file, idx) => (
                        <li
                          key={`${file.name}-${file.size}-${file.lastModified}`}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <Upload className="h-3 w-3 shrink-0 text-slate-400" />
                            <span className="truncate font-mono text-slate-800">
                              {file.name}
                            </span>
                            <span className="shrink-0 text-slate-400">
                              ({formatFileSize(file.size)})
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => removeDicomFile(idx)}
                            title="Remove file"
                            className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Images Acquired
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={techImagesAcquired}
                    onChange={(e) => {
                      setImagesManualEdit(true);
                      setTechImagesAcquired(e.target.value);
                    }}
                    placeholder="e.g. 42"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono focus:border-sky-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Contrast Used
                  </label>
                  <select
                    value={techContrastUsed}
                    onChange={(e) => setTechContrastUsed(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Dose / DLP
                </label>
                <input
                  type="text"
                  value={techDoseDlp}
                  onChange={(e) => setTechDoseDlp(e.target.value)}
                  placeholder="e.g. 450 mGy·cm"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono focus:border-sky-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Technologist Notes
                </label>
                <textarea
                  rows={3}
                  value={techNotes}
                  onChange={(e) => setTechNotes(e.target.value)}
                  placeholder="Patient tolerance, positioning notes, IV site, or image quality comments…"
                  className="w-full rounded-lg border border-slate-300 p-2.5 focus:border-sky-600 focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-purple-200 bg-purple-50/70 px-3 py-2 font-medium text-purple-950">
                <input
                  type="checkbox"
                  checked={autoRunAiCheck}
                  onChange={(e) => setAutoRunAiCheck(e.target.checked)}
                  disabled={submitting}
                  className="h-4 w-4 rounded border-purple-300 text-purple-600"
                />
                <span>
                  Run AI QC &amp; Dose Check automatically
                  <span className="ml-1 text-[11px] font-normal text-purple-700">
                    ({agentHealth?.online ? 'Project 5 online' : 'Project 5 offline'})
                  </span>
                </span>
              </label>

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={closeCompleteModal}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {uploadStage === 'uploading'
                    ? `Uploading ${dicomFiles.length} DICOM${dicomFiles.length === 1 ? '' : 's'}…`
                    : uploadStage === 'completing' || submitting
                      ? 'Completing Exam…'
                      : dicomFiles.length > 0
                        ? `Upload ${dicomFiles.length} DICOM${dicomFiles.length === 1 ? '' : 's'} & Complete`
                        : 'Confirm & Complete Exam'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* AI Acquisition QC & Dose Review Modal */}
      {qcModalRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-purple-300 bg-white shadow-2xl">
            {(() => {
              const payload = qcModalRecord.payload;
              const proto = payload?.protocol_support;
              const qc = payload?.acquisition_qc;
              const dose = payload?.dose_stewardship;
              const stage3 = payload?.handoffs?.stage3_reading;
              const stage6 = payload?.handoffs?.stage6_equipment;
              const readyForReading =
                stage3?.ready_for_reading ?? payload?.ready_for_reading ?? false;
              const scannerFault =
                Boolean(qc?.scanner_fault_suspected) ||
                Boolean(stage6?.scanner_fault_suspected);
              const approvalRequired = Boolean(
                proto?.radiologist_approval_required ??
                  qcModalRecord.radiologist_approval_required === 1
              );
              const approvalStatus =
                proto?.approval_status ||
                qcModalRecord.protocol_approval_status ||
                'not_required';
              const protocolApproved = approvalStatus === 'approved';
              const drlPct =
                dose?.percent_of_drl ?? qcModalRecord.percent_of_drl ?? null;
              const barPct =
                drlPct !== null && Number.isFinite(drlPct)
                  ? Math.min(100, Math.max(0, drlPct))
                  : 0;

              return (
                <>
                  <div className="flex items-center justify-between border-b border-purple-200 bg-purple-50 px-5 py-4">
                    <div>
                      <h3 className="flex flex-wrap items-center gap-2 text-base font-bold text-purple-950">
                        <Sparkles className="h-4 w-4 text-purple-600" />
                        AI Acquisition QC &amp; Dose Review —{' '}
                        {qcModalRecord.accession_number}
                        <span className="rounded-full bg-purple-600 px-2 py-0.5 text-[11px] font-bold text-white">
                          {qcModalRecord.status}
                        </span>
                        {payload?.llm_mode && (
                          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-purple-800 ring-1 ring-purple-200">
                            {payload.llm_mode === 'openai'
                              ? `OpenAI (${payload.llm_model || 'gpt-5'})`
                              : 'Rules Fallback'}
                          </span>
                        )}
                      </h3>
                      <p className="text-xs text-purple-800">
                        Thread{' '}
                        <span className="font-mono">
                          {qcModalRecord.thread_id || 'N/A'}
                        </span>{' '}
                        · Record{' '}
                        <span className="font-mono">
                          {qcModalRecord.record_id}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={aiSignoffLoading !== null}
                      onClick={() => setQcModalRecord(null)}
                      className="rounded-lg p-1 text-purple-600 hover:bg-purple-100 disabled:opacity-40"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>

                  <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                    {/* Stage 2 -> 6 Equipment Alert Banner */}
                    {scannerFault && (
                      <div className="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-rose-950">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                        <div>
                          <p className="font-bold uppercase tracking-wide text-rose-800">
                            Stage 2 → 6 Equipment Service Alert (Scanner Fault Suspected)
                          </p>
                          <p className="mt-0.5 text-rose-900">
                            Station AE:{' '}
                            <span className="font-mono font-bold">
                              {stage6?.station_ae ||
                                stage6?.station_ae_title ||
                                selected?.scheduled_station_ae_title ||
                                'UNKNOWN_AE'}
                            </span>
                            {(stage6?.reason || stage6?.fault_details) &&
                              ` · ${stage6?.reason || stage6?.fault_details}`}
                          </p>
                          {stage6?.recommended_action && (
                            <p className="mt-0.5 text-[11px] font-semibold text-rose-800">
                              Recommended Action: {stage6.recommended_action}
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Stage 2 -> 3 Reading Handoff Banner */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Stage 2 → 3 Reading Handoff
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            readyForReading
                              ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                              : 'bg-amber-100 text-amber-900 ring-1 ring-amber-300'
                          }`}
                        >
                          {readyForReading ? 'Ready for Reading' : 'Hold'}
                        </span>
                      </div>
                      {stage3?.hold_reason && !readyForReading && (
                        <span className="text-[11px] font-medium text-amber-900">
                          Hold Reason: {stage3.hold_reason}
                        </span>
                      )}
                    </div>

                    {/* Protocol Support Summary */}
                    <div className="rounded-xl border border-purple-200 bg-purple-50/40 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-bold text-purple-950">
                          1. Protocol Support Summary
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {approvalRequired ? (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                protocolApproved
                                  ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                                  : 'bg-amber-100 text-amber-900 ring-1 ring-amber-300'
                              }`}
                            >
                              {protocolApproved
                                ? `Approved${proto?.approved_by ? ` by ${proto.approved_by}` : ''}`
                                : 'Radiologist Approval Required'}
                            </span>
                          ) : (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                              Standard Protocol
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 space-y-1 text-[11px] text-slate-700">
                        <p>
                          <span className="font-semibold">Recommended:</span>{' '}
                          <span className="font-mono font-bold text-purple-900">
                            {proto?.recommended_protocol_id ||
                              qcModalRecord.recommended_protocol_id ||
                              '—'}
                          </span>{' '}
                          {proto?.recommended_protocol_name ||
                            qcModalRecord.recommended_protocol_name ||
                            ''}
                        </p>
                        {(proto?.alternative_protocol_id ||
                          proto?.alternative_protocol_name) && (
                          <p>
                            <span className="font-semibold">Alternative:</span>{' '}
                            <span className="font-mono">
                              {proto?.alternative_protocol_id}
                            </span>{' '}
                            {proto?.alternative_protocol_name}
                          </p>
                        )}
                        {proto?.reason && (
                          <p className="text-slate-600">{proto.reason}</p>
                        )}
                        {(proto?.patient_adjustments?.length ?? 0) > 0 && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {proto!.patient_adjustments.map((adj, idx) => (
                              <span
                                key={idx}
                                className="rounded bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-900"
                              >
                                {adj}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Parallel Agents: Acquisition QC + Dose Stewardship */}
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {/* Agent 2: Acquisition QC */}
                      <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-bold text-slate-900">
                            2. Acquisition QC
                          </p>
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              qc?.result === 'PASS'
                                ? 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                                : qc?.result === 'WARN'
                                  ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300'
                                  : 'bg-rose-100 text-rose-800 ring-1 ring-rose-300'
                            }`}
                          >
                            {qc?.result || qcModalRecord.qc_result || 'N/A'}
                          </span>
                        </div>

                        {qc ? (
                          <div className="mt-2.5 space-y-2 text-[11px] text-slate-700">
                            <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2">
                              <div>
                                <span className="text-slate-500">Images:</span>{' '}
                                <strong className="font-mono">
                                  {qc.actual_images} / {qc.expected_min_images}{' '}
                                  min
                                </strong>
                              </div>
                              <div>
                                <span className="text-slate-500">Series:</span>{' '}
                                <strong className="font-mono">
                                  {qc.actual_series_count} /{' '}
                                  {qc.expected_series_count}
                                </strong>
                              </div>
                            </div>

                            <div className="flex flex-wrap gap-1.5">
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                  qc.completeness_ok
                                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                                    : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                                }`}
                              >
                                Completeness:{' '}
                                {qc.completeness_ok ? 'OK' : 'Incomplete'}
                              </span>
                              <span
                                className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                  qc.header_consistency_ok
                                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                                    : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                                }`}
                              >
                                Headers:{' '}
                                {qc.header_consistency_ok
                                  ? 'Consistent'
                                  : 'Mismatch'}
                              </span>
                            </div>

                            {qc.issues?.length > 0 ? (
                              <div className="rounded-lg bg-amber-50 p-2 text-amber-950 ring-1 ring-amber-200">
                                <p className="font-bold">QC Issues:</p>
                                <ul className="mt-0.5 list-disc pl-4">
                                  {qc.issues.map((issue, idx) => (
                                    <li key={idx}>{issue}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : (
                              <p className="text-emerald-700">
                                No image quality or header consistency issues
                                detected.
                              </p>
                            )}

                            {qc.repeat_reason && (
                              <p className="rounded-lg bg-rose-50 p-2 font-medium text-rose-900 ring-1 ring-rose-200">
                                <strong>Repeat Reason:</strong>{' '}
                                {qc.repeat_reason}
                              </p>
                            )}

                            {qc.qc_notes_for_reader && (
                              <p className="text-slate-600">
                                <strong>Notes for Reader:</strong>{' '}
                                {qc.qc_notes_for_reader}
                              </p>
                            )}
                          </div>
                        ) : (
                          <p className="mt-2 text-[11px] text-slate-500">
                            QC evaluation has not been executed yet.
                          </p>
                        )}
                      </div>

                      {/* Agent 3: Dose Stewardship */}
                      <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-bold text-slate-900">
                            3. Dose Stewardship
                          </p>
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              dose?.alert || qcModalRecord.dose_alert === 1
                                ? 'bg-rose-100 text-rose-800 ring-1 ring-rose-300'
                                : 'bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300'
                            }`}
                          >
                            {dose?.alert || qcModalRecord.dose_alert === 1
                              ? 'Dose Alert'
                              : 'Within DRL'}
                          </span>
                        </div>

                        {dose ? (
                          <div className="mt-2.5 space-y-2 text-[11px] text-slate-700">
                            {(dose.alert || qcModalRecord.dose_alert === 1) && (
                              <div className="rounded-lg border border-rose-300 bg-gradient-to-r from-purple-50 to-rose-50 p-2.5 text-rose-950">
                                <p className="font-bold text-rose-800">
                                  ⚠ Dose Stewardship Alert
                                </p>
                                <p className="mt-0.5">
                                  {dose.alert_reason ||
                                    dose.alert_reasons?.join('; ') ||
                                    'Exposure exceeded institutional DRL or clinical dose safety rule.'}
                                </p>
                              </div>
                            )}

                            {drlPct !== null && (
                              <div>
                                <div className="mb-1 flex items-center justify-between font-semibold">
                                  <span>% of Reference DRL</span>
                                  <span
                                    className={`font-mono font-bold ${
                                      drlPct > 100
                                        ? 'text-rose-700'
                                        : drlPct >= 80
                                          ? 'text-amber-700'
                                          : 'text-emerald-700'
                                    }`}
                                  >
                                    {drlPct.toFixed(1)}%
                                  </span>
                                </div>
                                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                                  <div
                                    className={`h-full rounded-full transition-all ${
                                      drlPct > 100
                                        ? 'bg-rose-600'
                                        : drlPct >= 80
                                          ? 'bg-amber-500'
                                          : 'bg-emerald-500'
                                    }`}
                                    style={{ width: `${barPct}%` }}
                                  />
                                </div>
                              </div>
                            )}

                            <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2 font-mono">
                              <div>
                                <span className="font-sans text-slate-500">
                                  CTDIvol:
                                </span>{' '}
                                <strong>
                                  {dose.ctdivol_mgy ?? '—'}
                                  {dose.drl_ctdivol_mgy
                                    ? ` / ${dose.drl_ctdivol_mgy} mGy`
                                    : ' mGy'}
                                </strong>
                              </div>
                              <div>
                                <span className="font-sans text-slate-500">
                                  DLP:
                                </span>{' '}
                                <strong>
                                  {dose.dlp_mgycm ?? '—'}
                                  {dose.drl_dlp_mgycm
                                    ? ` / ${dose.drl_dlp_mgycm}`
                                    : ''}{' '}
                                  mGy·cm
                                </strong>
                              </div>
                              {dose.dap_gycm2 != null && (
                                <div>
                                  <span className="font-sans text-slate-500">
                                    DAP:
                                  </span>{' '}
                                  <strong>
                                    {dose.dap_gycm2}
                                    {dose.drl_dap_gycm2
                                      ? ` / ${dose.drl_dap_gycm2}`
                                      : ''}{' '}
                                    Gy·cm²
                                  </strong>
                                </div>
                              )}
                              <div>
                                <span className="font-sans text-slate-500">
                                  Cumulative DLP:
                                </span>{' '}
                                <strong>
                                  {dose.cumulative_dlp_mgycm ?? '—'} mGy·cm
                                </strong>
                              </div>
                            </div>

                            <p>
                              <span className="font-semibold">Contrast:</span>{' '}
                              {dose.contrast_status ||
                                (dose.contrast_used ? 'Administered' : 'None')}
                            </p>
                            {dose.summary && (
                              <p className="text-slate-600">{dose.summary}</p>
                            )}
                          </div>
                        ) : (
                          <p className="mt-2 text-[11px] text-slate-500">
                            Dose metrics not evaluated yet.
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Collapsible LangGraph Audit Trace */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50">
                      <button
                        type="button"
                        onClick={() => setAuditTraceOpen((v) => !v)}
                        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <span className="flex items-center gap-1.5">
                          {auditTraceOpen ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                          LangGraph Audit Trace (
                          {payload?.audit_trace?.length ?? 0} steps)
                        </span>
                        <span className="font-mono text-[10px] font-normal text-slate-500">
                          SqliteSaver Checkpoint
                        </span>
                      </button>
                      {auditTraceOpen && (
                        <div className="border-t border-slate-200 px-3.5 py-2.5">
                          {(payload?.audit_trace?.length ?? 0) === 0 ? (
                            <p className="text-[11px] text-slate-500">
                              No trace entries recorded.
                            </p>
                          ) : (
                            <ol className="list-decimal space-y-1 pl-4 font-mono text-[11px] text-slate-700">
                              {payload!.audit_trace.map((entry, idx) => (
                                <li key={idx}>{formatAuditEntry(entry)}</li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Reviewer Notes */}
                    {canAcquireAi && (
                      <div>
                        <label className="mb-1 block font-semibold text-slate-700">
                          Reviewer Decision Notes (optional)
                        </label>
                        <input
                          type="text"
                          value={signoffNotes}
                          onChange={(e) => setSignoffNotes(e.target.value)}
                          placeholder="e.g. Verified coverage and DRL; releasing to reading queue"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-purple-600 focus:outline-none"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
                    <button
                      type="button"
                      disabled={aiSignoffLoading !== null}
                      onClick={() => setQcModalRecord(null)}
                      className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      Close
                    </button>

                    {canAcquireAi && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={aiSignoffLoading !== null}
                          onClick={() =>
                            handleAiSignoff(
                              qcModalRecord.record_id,
                              'escalate'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                          <ShieldAlert className="h-3.5 w-3.5" />
                          {aiSignoffLoading === 'escalate'
                            ? 'Escalating…'
                            : 'Escalate'}
                        </button>

                        <button
                          type="button"
                          disabled={aiSignoffLoading !== null}
                          onClick={() =>
                            handleAiSignoff(
                              qcModalRecord.record_id,
                              'request_repeat'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {aiSignoffLoading === 'request_repeat'
                            ? 'Requesting…'
                            : 'Request Repeat Scan'}
                        </button>

                        <button
                          type="button"
                          disabled={
                            aiSignoffLoading !== null ||
                            protocolApproved ||
                            (approvalRequired && !canApproveProtocol)
                          }
                          title={
                            protocolApproved
                              ? 'Protocol already approved'
                              : approvalRequired && !canApproveProtocol
                                ? 'Radiologist or Admin role required to approve deviated protocol'
                                : 'Approve protocol'
                          }
                          onClick={() =>
                            handleAiSignoff(
                              qcModalRecord.record_id,
                              'approve_protocol'
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-purple-300 bg-purple-50 px-3 py-2 text-xs font-semibold text-purple-900 hover:bg-purple-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {protocolApproved
                            ? 'Protocol Approved'
                            : approvalRequired && !canApproveProtocol
                              ? 'Approve Protocol (Rad/Admin)'
                              : aiSignoffLoading === 'approve_protocol'
                                ? 'Approving…'
                                : 'Approve Protocol'}
                        </button>

                        <button
                          type="button"
                          disabled={aiSignoffLoading !== null}
                          onClick={() =>
                            handleAiSignoff(
                              qcModalRecord.record_id,
                              'sign_off'
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-700 disabled:opacity-50"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {aiSignoffLoading === 'sign_off'
                            ? 'Signing Off…'
                            : 'Sign Off & Release to Reading'}
                        </button>
                      </div>
                    )}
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
