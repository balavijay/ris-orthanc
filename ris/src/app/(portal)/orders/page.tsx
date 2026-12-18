'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Ban,
  ClipboardList,
  Eye,
  FileSearch,
  Info,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  AllergyBadge,
  ModalityBadge,
  OrderStatusBadge,
  PacsTierBadge,
  PregnancyBadge,
  PriorityBadge,
  ReportStatusBadge,
  formatDate,
  formatDateTime,
  isPositiveAllergy,
} from '@/components/ClinicalBadges';
import { SortableHeader } from '@/components/SortableHeader';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import { ViewerButtons } from '@/components/ViewerButtons';
import {
  compareSortValues,
  priorityRank,
  toTimestamp,
  useTableSort,
  type SortValue,
} from '@/lib/table-sort';
import type {
  OrderDetailResponse,
  Patient,
  RadiologyOrderWithContext,
  SessionUser,
} from '@/lib/types';

interface ProcedurePreset {
  code: string;
  description: string;
  modality: string;
  body_site: string;
  laterality: string;
  contrast_planned: 'Y' | 'N';
  protocol_name: string;
  ae_title: string;
  location: string;
}

interface PatientOption extends Patient {
  order_count?: number;
  accession_numbers?: string[];
}

interface ExamDraftItem {
  id: string;
  requested_procedure_code: string;
  requested_procedure_description: string;
  modality: string;
  body_site: string;
  laterality: string;
  clinical_indication: string;
  priority: string;
  contrast_planned: string;
  protocol_name: string;
  scheduled_station_ae_title: string;
  scheduled_location: string;
  scheduled_date_time: string;
}

function createInitialExamItem(_offsetHours = 1): ExamDraftItem {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    requested_procedure_code: '71260',
    requested_procedure_description: 'CT Chest w/ IV Contrast',
    modality: 'CT',
    body_site: 'Chest',
    laterality: 'Bilateral',
    clinical_indication: '',
    priority: 'Routine',
    contrast_planned: 'Y',
    protocol_name: 'CHEST_PE_CONTRAST',
    scheduled_station_ae_title: 'DAL_CT_ED1',
    scheduled_location: 'ED CT Suite 1 (ground floor)',
    scheduled_date_time: '',
  };
}

const PROCEDURE_PRESETS: ProcedurePreset[] = [
  {
    code: '71260',
    description: 'CT Chest w/ IV Contrast',
    modality: 'CT',
    body_site: 'Chest',
    laterality: 'Bilateral',
    contrast_planned: 'Y',
    protocol_name: 'CHEST_PE_CONTRAST',
    ae_title: 'DAL_CT_ED1',
    location: 'ED CT Suite 1 (ground floor)',
  },
  {
    code: '70553',
    description: 'MRI Brain w/ & w/o Contrast',
    modality: 'MR',
    body_site: 'Brain',
    laterality: 'Midline',
    contrast_planned: 'Y',
    protocol_name: 'BRAIN_STROKE_GAD',
    ae_title: 'DAL_MR_02',
    location: 'Main MRI Bay 2 (1st floor)',
  },
  {
    code: '74177',
    description: 'CT Abdomen & Pelvis w/ Contrast',
    modality: 'CT',
    body_site: 'Abdomen/Pelvis',
    laterality: 'Midline',
    contrast_planned: 'Y',
    protocol_name: 'ABD_PEL_ROUTINE_IV',
    ae_title: 'DAL_CT_01',
    location: 'Main CT Suite 1 (1st floor)',
  },
  {
    code: '71046',
    description: 'XR Chest 2 Views (PA & Lateral)',
    modality: 'CR',
    body_site: 'Chest',
    laterality: 'Bilateral',
    contrast_planned: 'N',
    protocol_name: 'CXR_2V_PA_LAT',
    ae_title: 'DAL_CR_01',
    location: 'Radiography Room 1 (ground floor)',
  },
  {
    code: '76700',
    description: 'US Abdomen Complete',
    modality: 'US',
    body_site: 'Abdomen',
    laterality: 'Midline',
    contrast_planned: 'N',
    protocol_name: 'US_ABD_COMPLETE',
    ae_title: 'FTW_US_01',
    location: 'Ultrasound Room 1 (2nd floor)',
  },
  {
    code: '77067',
    description: 'Screening Mammography Bilateral',
    modality: 'MG',
    body_site: 'Breast',
    laterality: 'Bilateral',
    contrast_planned: 'N',
    protocol_name: 'MG_SCREEN_TOMO',
    ae_title: 'PLA_MG_01',
    location: 'Breast Center Suite A (2nd floor)',
  },
  {
    code: '78815',
    description: 'PET/CT Skull Base to Mid-Thigh',
    modality: 'PT',
    body_site: 'Whole Body',
    laterality: 'Midline',
    contrast_planned: 'N',
    protocol_name: 'FDG_ONCOLOGY_WB',
    ae_title: 'DAL_PT_01',
    location: 'Nuclear Med PET Bay (3rd floor)',
  },
];

function FieldGrid({
  items,
}: {
  items: Array<{ label: string; value: string | number | null | undefined; mono?: boolean }>;
}) {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <div
          key={item.label}
          className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-2"
        >
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            {item.label}
          </p>
          <p
            className={`mt-0.5 break-all text-xs font-medium text-slate-800 ${
              item.mono ? 'font-mono' : ''
            }`}
          >
            {item.value === null || item.value === undefined || item.value === ''
              ? '—'
              : String(item.value)}
          </p>
        </div>
      ))}
    </div>
  );
}

type OrderSortKey =
  | 'order'
  | 'patient'
  | 'procedure'
  | 'priority'
  | 'safety'
  | 'pacs'
  | 'actions';

const ORDER_SORT_ACCESSORS: Record<
  OrderSortKey,
  (ord: RadiologyOrderWithContext) => SortValue
> = {
  order: (ord) =>
    toTimestamp(ord.order_date_time) ?? toTimestamp(ord.last_updated_date_time),
  patient: (ord) => ord.patient_name,
  procedure: (ord) => `${ord.modality} ${ord.requested_procedure_description}`,
  priority: (ord) => priorityRank(ord.priority),
  safety: (ord) => `${ord.allergy_status || 'NKDA'} ${ord.report_status || ''}`,
  pacs: (ord) =>
    `${ord.pacs_tier} ${String(ord.pacs_instance_count).padStart(6, '0')}`,
  actions: (ord) =>
    ord.pacs_tier === 'ACTIVE'
      ? 'Archive'
      : ord.pacs_tier === 'ARCHIVE'
        ? 'Restore'
        : 'Inspect',
};

const ORDER_DESC_FIRST_KEYS: readonly OrderSortKey[] = ['order', 'priority'];

function defaultOrderComparator(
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

export default function OrdersPage() {
  const [orders, setOrders] = useState<RadiologyOrderWithContext[]>([]);
  const [patients, setPatients] = useState<PatientOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const newOrderMrnRef = useRef<string | null>(null);
  const autoOpenedMrnRef = useRef(false);

  // Filters
  const [search, setSearch] = useState('');
  const [modality, setModality] = useState('ALL');
  const [priority, setPriority] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  const [facility, setFacility] = useState('ALL');
  const [pacsTier, setPacsTier] = useState('ALL');

  // 76-field Inspection Modal
  const [detail, setDetail] = useState<OrderDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeRecordId, setActiveRecordId] = useState<string | null>(null);

  // Transferring state
  const [transferringId, setTransferringId] = useState<string | null>(null);

  // New Order Drawer (Multi-Exam under 1 MRN)
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderSafety, setOrderSafety] = useState({
    mrn: '',
    allergy_status: 'NKDA',
    contrast_reaction_history: 'None',
    pregnancy_screening_status: 'N/A',
  });
  const [examItems, setExamItems] = useState<ExamDraftItem[]>(() => [
    createInitialExamItem(1),
  ]);
  const [activeExamIndex, setActiveExamIndex] = useState(0);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mrnParam = params.get('newOrderMrn')?.trim();
    if (mrnParam) {
      newOrderMrnRef.current = mrnParam;
    }

    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) setCurrentUser(d.user);
      })
      .catch(() => {});

    fetch('/api/patients')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.patients) {
          const list = d.patients as PatientOption[];
          setPatients(list);
          const prefillMrn = newOrderMrnRef.current;
          if (
            prefillMrn &&
            !autoOpenedMrnRef.current &&
            list.some((p) => p.mrn === prefillMrn)
          ) {
            autoOpenedMrnRef.current = true;
            setOrderSafety((prev) => ({ ...prev, mrn: prefillMrn }));
            setNewOrderOpen(true);
          } else if (list.length > 0) {
            setOrderSafety((prev) =>
              prev.mrn ? prev : { ...prev, mrn: list[0].mrn }
            );
          }
        }
      })
      .catch(() => {});
  }, []);

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (modality !== 'ALL') qs.set('modality', modality);
      if (priority !== 'ALL') qs.set('priority', priority);
      if (status !== 'ALL') qs.set('status', status);
      if (facility !== 'ALL') qs.set('facility', facility);
      if (pacsTier !== 'ALL') qs.set('pacsTier', pacsTier);
      const res = await fetch(`/api/orders?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        setOrders(json.orders || []);
      }
    } finally {
      setLoading(false);
    }
  }, [search, modality, priority, status, facility, pacsTier]);

  useEffect(() => {
    const t = setTimeout(fetchOrders, 180);
    return () => clearTimeout(t);
  }, [fetchOrders]);

  const facilityOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of orders) {
      if (o.facility_code) {
        map.set(o.facility_code, o.facility_name || o.facility_code);
      }
    }
    return Array.from(map.entries());
  }, [orders]);

  const {
    sortedRows: sortedOrders,
    sortKey,
    sortDirection,
    onSort,
  } = useTableSort(orders, {
    accessors: ORDER_SORT_ACCESSORS,
    initialKey: 'order',
    initialDirection: 'desc',
    defaultComparator: defaultOrderComparator,
    descFirstKeys: ORDER_DESC_FIRST_KEYS,
  });

  async function openOrderModal(recordId: string) {
    setActiveRecordId(recordId);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(recordId)}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        setDetail(json as OrderDetailResponse);
      }
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleTransfer(
    order: RadiologyOrderWithContext,
    targetTier: 'ACTIVE' | 'ARCHIVE'
  ) {
    setTransferringId(order.record_id);
    try {
      const res = await fetch('/api/pacs/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: order.record_id,
          target_tier: targetTier,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: `Transfer to ${targetTier} failed (${res.status})`,
          description: json.error || 'PACS server unavailable',
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Verified Move: ${order.accession_number} → ${targetTier}`,
        description: `Verified ${json.transfer?.destInstanceCount ?? ''} instances and removed from source tier.`,
      });
      await fetchOrders();
      if (activeRecordId === order.record_id) {
        openOrderModal(order.record_id);
      }
    } finally {
      setTransferringId(null);
    }
  }

  async function handleCancelOrder(recordId: string) {
    const res = await fetch(`/api/orders/${encodeURIComponent(recordId)}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (!res.ok) {
      pushToast({
        type: 'error',
        title: 'Cancel failed',
        description: json.error || 'Unable to cancel order',
      });
      return;
    }
    pushToast({
      type: 'info',
      title: `Order ${recordId} cancelled`,
      description: json.mwlSync?.message || 'Status updated to Cancelled',
    });
    await fetchOrders();
    if (activeRecordId === recordId) {
      openOrderModal(recordId);
    }
  }

  const selectedPatientExistingOrders = useMemo(() => {
    if (!orderSafety.mrn) return [];
    return orders.filter((o) => o.mrn === orderSafety.mrn);
  }, [orders, orderSafety.mrn]);

  const selectedPatientOption = useMemo(
    () => patients.find((p) => p.mrn === orderSafety.mrn) ?? null,
    [patients, orderSafety.mrn]
  );

  const selectedPatientAccessions = useMemo(() => {
    if (selectedPatientOption?.accession_numbers?.length) {
      return selectedPatientOption.accession_numbers;
    }
    return selectedPatientExistingOrders.map((o) => o.accession_number);
  }, [selectedPatientOption, selectedPatientExistingOrders]);

  const duplicateModalityBodyNotices = useMemo(() => {
    if (!orderSafety.mrn) return [];
    const activeExisting = selectedPatientExistingOrders.filter(
      (o) => (o.order_status || '').toLowerCase() !== 'cancelled'
    );
    const notices: string[] = [];
    examItems.forEach((item, idx) => {
      const mod = item.modality.trim().toUpperCase();
      const site = item.body_site.trim().toLowerCase();
      if (!mod || !site) return;
      const match = activeExisting.find(
        (o) =>
          o.modality.trim().toUpperCase() === mod &&
          (o.body_site || '').trim().toLowerCase() === site
      );
      if (match) {
        notices.push(
          `Exam #${idx + 1} (${mod} · ${item.body_site}) matches existing active exam ${match.accession_number} (${match.order_status}).`
        );
      }
    });
    return notices;
  }, [orderSafety.mrn, selectedPatientExistingOrders, examItems]);

  function updateExamItem(index: number, patch: Partial<ExamDraftItem>) {
    setExamItems((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item))
    );
  }

  function addExamCard(preset?: ProcedurePreset) {
    setExamItems((prev) => {
      const nextIndex = prev.length;
      const base = createInitialExamItem(nextIndex + 1);
      const nextItem: ExamDraftItem = preset
        ? {
            ...base,
            requested_procedure_code: preset.code,
            requested_procedure_description: preset.description,
            modality: preset.modality,
            body_site: preset.body_site,
            laterality: preset.laterality,
            contrast_planned: preset.contrast_planned,
            protocol_name: preset.protocol_name,
            scheduled_station_ae_title: preset.ae_title,
            scheduled_location: preset.location,
          }
        : base;
      setActiveExamIndex(nextIndex);
      return [...prev, nextItem];
    });
  }

  function removeExamCard(index: number) {
    setExamItems((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((_, idx) => idx !== index);
      setActiveExamIndex((cur) => Math.min(cur, next.length - 1));
      return next;
    });
  }

  async function handleCreateOrder(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingOrder(true);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mrn: orderSafety.mrn,
          allergy_status: orderSafety.allergy_status,
          contrast_reaction_history: orderSafety.contrast_reaction_history,
          pregnancy_screening_status: orderSafety.pregnancy_screening_status,
          exams: examItems.map((item) => {
            const schedDt = item.scheduled_date_time.trim();
            return {
              requested_procedure_code: item.requested_procedure_code,
              requested_procedure_description:
                item.requested_procedure_description,
              modality: item.modality,
              body_site: item.body_site,
              laterality: item.laterality,
              clinical_indication: item.clinical_indication,
              priority: item.priority,
              order_status: schedDt ? 'Scheduled' : 'Ordered',
              contrast_planned: item.contrast_planned,
              protocol_name: item.protocol_name,
              scheduled_station_ae_title: item.scheduled_station_ae_title,
              scheduled_location: item.scheduled_location,
              scheduled_date_time: schedDt || undefined,
            };
          }),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Order creation failed',
          description: json.error || 'Please check required fields',
        });
        return;
      }
      const createdList: RadiologyOrderWithContext[] = Array.isArray(
        json.orders
      )
        ? json.orders
        : json.order
          ? [json.order]
          : [];
      const accs = createdList.map((o) => o.accession_number).filter(Boolean);
      const mwlSyncedCount = Array.isArray(json.mwlSyncs)
        ? json.mwlSyncs.filter((m: { synced?: boolean }) => m.synced).length
        : json.mwlSync?.synced
          ? 1
          : 0;
      pushToast({
        type: 'success',
        title:
          accs.length > 1
            ? `${accs.length} Exams Placed under ${orderSafety.mrn}`
            : `Order ${accs[0] || ''} placed under ${orderSafety.mrn}`,
        description: `ACC#: ${accs.join(', ')} · MWL synced: ${mwlSyncedCount}/${createdList.length || 1}`,
      });
      setNewOrderOpen(false);
      setExamItems([createInitialExamItem(1)]);
      setActiveExamIndex(0);
      fetchOrders();
      fetch('/api/patients')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.patients) setPatients(d.patients);
        })
        .catch(() => {});
    } finally {
      setSubmittingOrder(false);
    }
  }

  function applyPreset(preset: ProcedurePreset) {
    updateExamItem(activeExamIndex, {
      requested_procedure_code: preset.code,
      requested_procedure_description: preset.description,
      modality: preset.modality,
      body_site: preset.body_site,
      laterality: preset.laterality,
      contrast_planned: preset.contrast_planned,
      protocol_name: preset.protocol_name,
      scheduled_station_ae_title: preset.ae_title,
      scheduled_location: preset.location,
    });
  }

  const canCreateOrder =
    currentUser?.role === 'DOCTOR' || currentUser?.role === 'ADMIN';
  const canTransferPacs =
    currentUser?.role === 'ADMIN' || currentUser?.role === 'RADIOLOGIST';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Radiology Orders & 76-Field Clinical Record
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Filter imaging orders, inspect HL7/DICOM metadata, launch PersistentVision/OHIF
            viewers, and manage PACS tiering
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchOrders}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreateOrder && (
            <button
              type="button"
              onClick={() => setNewOrderOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-700"
            >
              <Plus className="h-4 w-4" />
              New Order
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm sm:grid-cols-2 lg:grid-cols-7">
        <div className="relative lg:col-span-2">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search accession, MRN, patient, CPT…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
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
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700"
        >
          <option value="ALL">All Priorities</option>
          <option value="STAT">STAT</option>
          <option value="Urgent">Urgent</option>
          <option value="Routine">Routine</option>
        </select>

        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700"
        >
          <option value="ALL">All Statuses</option>
          <option value="Scheduled">Scheduled</option>
          <option value="In Progress">In Progress</option>
          <option value="Completed">Completed</option>
          <option value="Cancelled">Cancelled</option>
        </select>

        <select
          value={facility}
          onChange={(e) => setFacility(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700"
        >
          <option value="ALL">All Facilities</option>
          {facilityOptions.map(([code, name]) => (
            <option key={code} value={code}>
              {code} — {name}
            </option>
          ))}
        </select>

        <select
          value={pacsTier}
          onChange={(e) => setPacsTier(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700"
        >
          <option value="ALL">All PACS Tiers</option>
          <option value="ACTIVE">ACTIVE (:8042)</option>
          <option value="ARCHIVE">ARCHIVE (:8043)</option>
          <option value="NONE">NONE</option>
        </select>
      </div>

      {/* Orders Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-700">
            Showing {orders.length} radiology orders
          </span>
          <span>Click any row to open full 76-field inspection modal</span>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <SortableHeader
                  label="Order / Accession"
                  columnKey="order"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Patient"
                  columnKey="patient"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Procedure & Modality"
                  columnKey="procedure"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Priority & Status"
                  columnKey="priority"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Safety"
                  columnKey="safety"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="PACS Tier & Viewer"
                  columnKey="pacs"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Actions"
                  columnKey="actions"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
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
                    Loading radiology orders…
                  </td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-sm text-slate-400"
                  >
                    No orders matched the active filters.
                  </td>
                </tr>
              ) : (
                sortedOrders.map((ord) => (
                  <tr
                    key={ord.record_id}
                    onClick={() => openOrderModal(ord.record_id)}
                    className="cursor-pointer transition hover:bg-sky-50/40"
                  >
                    <td className="whitespace-nowrap px-4 py-3">
                      <p className="font-mono font-bold text-sky-700">
                        {ord.accession_number}
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">
                        {ord.record_id} · {formatDate(ord.order_date_time)}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">
                        {ord.patient_name}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {ord.mrn} · {ord.facility_code || '—'}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <ModalityBadge modality={ord.modality} />
                        <span className="font-semibold text-slate-900">
                          {ord.requested_procedure_description}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {ord.body_site || '—'}
                        {ord.laterality ? ` (${ord.laterality})` : ''}
                        {ord.contrast_planned === 'Y' ? ' · IV Contrast' : ''}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <PriorityBadge priority={ord.priority} />
                        <OrderStatusBadge status={ord.order_status} />
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <AllergyBadge
                          allergy={ord.allergy_status}
                          contrastReaction={ord.contrast_reaction_history}
                        />
                        {ord.report_status && (
                          <ReportStatusBadge
                            status={ord.report_status}
                            critical={ord.critical_finding_flag}
                          />
                        )}
                      </div>
                    </td>
                    <td
                      className="px-4 py-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-col items-start gap-1.5">
                        <PacsTierBadge
                          tier={ord.pacs_tier}
                          instanceCount={ord.pacs_instance_count}
                        />
                        <ViewerButtons
                          pacsTier={ord.pacs_tier}
                          viewerUrls={ord.viewer_urls}
                          compact
                        />
                      </div>
                    </td>
                    <td
                      className="whitespace-nowrap px-4 py-3 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openOrderModal(ord.record_id)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <FileSearch className="h-3 w-3" />
                          76 Fields
                        </button>
                        {canTransferPacs && ord.pacs_tier === 'ACTIVE' && (
                          <button
                            type="button"
                            disabled={transferringId === ord.record_id}
                            onClick={() => handleTransfer(ord, 'ARCHIVE')}
                            className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 py-1 text-[11px] font-semibold text-violet-800 hover:bg-violet-100 disabled:opacity-50"
                          >
                            <Archive className="h-3 w-3" />
                            Archive
                          </button>
                        )}
                        {canTransferPacs && ord.pacs_tier === 'ARCHIVE' && (
                          <button
                            type="button"
                            disabled={transferringId === ord.record_id}
                            onClick={() => handleTransfer(ord, 'ACTIVE')}
                            className="inline-flex items-center gap-1 rounded-md border border-cyan-200 bg-cyan-50 px-2 py-1 text-[11px] font-semibold text-cyan-800 hover:bg-cyan-100 disabled:opacity-50"
                          >
                            <ArchiveRestore className="h-3 w-3" />
                            Restore
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 76-Field Clinical Inspection Modal */}
      {activeRecordId && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-900 px-6 py-4 text-white">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-sky-300">
                    {activeRecordId}
                  </span>
                  {detail && (
                    <>
                      <span className="font-mono text-xs text-slate-300">
                        · ACC: {detail.order.accession_number}
                      </span>
                      <PriorityBadge priority={detail.order.priority} />
                      <OrderStatusBadge status={detail.order.order_status} />
                      <PacsTierBadge
                        tier={detail.order.pacs_tier}
                        instanceCount={detail.order.pacs_instance_count}
                      />
                    </>
                  )}
                </div>
                <h2 className="mt-1 text-base font-bold">
                  {detail
                    ? `${detail.order.requested_procedure_description} — ${detail.order.patient_name}`
                    : 'Loading 76-Field Clinical Record…'}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {detail && (
                  <ViewerButtons
                    pacsTier={detail.order.pacs_tier}
                    viewerUrls={detail.viewer_urls}
                    showExplorer
                    compact
                  />
                )}
                <button
                  type="button"
                  onClick={() => setActiveRecordId(null)}
                  className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto p-6">
              {detailLoading || !detail ? (
                <p className="py-12 text-center text-sm text-slate-500">
                  Loading complete 76-field order, patient, encounter, and audit
                  metadata…
                </p>
              ) : (
                <>
                  {/* Safety Banner */}
                  {(isPositiveAllergy(detail.order.allergy_status) ||
                    detail.order.contrast_planned === 'Y') && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
                      <div className="flex items-center gap-2.5 text-xs text-amber-950">
                        <ShieldAlert className="h-5 w-5 shrink-0 text-amber-700" />
                        <div>
                          <p className="font-bold">
                            Clinical Safety Screening Summary
                          </p>
                          <p className="mt-0.5">
                            Allergies: <strong>{detail.order.allergy_status || 'NKDA'}</strong>{' '}
                            · Contrast Reaction:{' '}
                            <strong>{detail.order.contrast_reaction_history || 'None'}</strong>{' '}
                            · Contrast Planned:{' '}
                            <strong>{detail.order.contrast_planned || 'N'}</strong>
                          </p>
                        </div>
                      </div>
                      <PregnancyBadge
                        status={detail.order.pregnancy_screening_status}
                      />
                    </div>
                  )}

                  {/* Quick Clinical Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                      <Eye className="h-4 w-4 text-sky-600" />
                      <span>PACS Tier:</span>
                      <PacsTierBadge
                        tier={detail.order.pacs_tier}
                        instanceCount={detail.order.pacs_instance_count}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canTransferPacs &&
                        detail.order.pacs_tier === 'ACTIVE' && (
                          <button
                            type="button"
                            disabled={transferringId === detail.order.record_id}
                            onClick={() =>
                              handleTransfer(detail.order, 'ARCHIVE')
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-violet-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-800 disabled:opacity-50"
                          >
                            <Archive className="h-3.5 w-3.5" />
                            Move to Archive
                          </button>
                        )}
                      {canTransferPacs &&
                        detail.order.pacs_tier === 'ARCHIVE' && (
                          <button
                            type="button"
                            disabled={transferringId === detail.order.record_id}
                            onClick={() =>
                              handleTransfer(detail.order, 'ACTIVE')
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-800 disabled:opacity-50"
                          >
                            <ArchiveRestore className="h-3.5 w-3.5" />
                            Restore to Active
                          </button>
                        )}
                      {canCreateOrder &&
                        detail.order.order_status === 'Scheduled' && (
                          <button
                            type="button"
                            onClick={() =>
                              handleCancelOrder(detail.order.record_id)
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Ban className="h-3.5 w-3.5" />
                            Cancel Order
                          </button>
                        )}
                    </div>
                  </div>

                  {/* 1. Patient */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      1. Patient Demographics & MPI (20 Fields)
                    </h3>
                    <FieldGrid
                      items={[
                        { label: 'MRN', value: detail.patient.mrn, mono: true },
                        {
                          label: 'Assigning Authority',
                          value: detail.patient.assigning_authority,
                          mono: true,
                        },
                        {
                          label: 'Identifier Type',
                          value: detail.patient.identifier_type,
                        },
                        {
                          label: 'Legal Family Name',
                          value: detail.patient.legal_family_name,
                        },
                        {
                          label: 'Legal Given Name',
                          value: detail.patient.legal_given_name,
                        },
                        {
                          label: 'Date of Birth',
                          value: formatDate(detail.patient.date_of_birth),
                        },
                        {
                          label: 'Administrative Sex',
                          value: detail.patient.administrative_sex,
                        },
                        {
                          label: 'Patient Status',
                          value: detail.patient.patient_status,
                        },
                        {
                          label: 'Address Line 1',
                          value: detail.patient.address_line1,
                        },
                        { label: 'City', value: detail.patient.city },
                        {
                          label: 'State / Region',
                          value: detail.patient.state_region,
                        },
                        {
                          label: 'Postal Code',
                          value: detail.patient.postal_code,
                        },
                        { label: 'Country', value: detail.patient.country },
                        {
                          label: 'Mobile Phone',
                          value: detail.patient.mobile_phone,
                        },
                        { label: 'Email', value: detail.patient.email },
                        {
                          label: 'Preferred Language',
                          value: detail.patient.preferred_language,
                        },
                        {
                          label: 'Interpreter Required',
                          value: detail.patient.interpreter_required,
                        },
                        {
                          label: 'Emergency Contact Name',
                          value: detail.patient.emergency_contact_name,
                        },
                        {
                          label: 'Emergency Relationship',
                          value: detail.patient.emergency_contact_relationship,
                        },
                        {
                          label: 'Emergency Phone',
                          value: detail.patient.emergency_contact_phone,
                        },
                      ]}
                    />
                  </section>

                  {/* 2. Encounter / Insurance */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      2. Encounter & Insurance Authorization (15 Fields)
                    </h3>
                    <FieldGrid
                      items={[
                        {
                          label: 'Encounter ID',
                          value: detail.encounter?.encounter_id,
                          mono: true,
                        },
                        {
                          label: 'Encounter Authority',
                          value: detail.encounter?.encounter_assigning_authority,
                        },
                        {
                          label: 'Patient Class',
                          value: detail.encounter?.patient_class,
                        },
                        {
                          label: 'Encounter Status',
                          value: detail.encounter?.encounter_status,
                        },
                        {
                          label: 'Facility Code',
                          value: detail.encounter?.facility_code,
                          mono: true,
                        },
                        {
                          label: 'Facility Name',
                          value: detail.encounter?.facility_name,
                        },
                        {
                          label: 'Current Location',
                          value: detail.encounter?.current_location,
                        },
                        {
                          label: 'Attending Provider ID',
                          value: detail.encounter?.attending_provider_id,
                          mono: true,
                        },
                        {
                          label: 'Attending Provider Name',
                          value: detail.encounter?.attending_provider_name,
                        },
                        {
                          label: 'Encounter Start',
                          value: formatDateTime(detail.encounter?.encounter_start),
                        },
                        {
                          label: 'Payer Name',
                          value: detail.encounter?.payer_name,
                        },
                        {
                          label: 'Member ID',
                          value: detail.encounter?.member_id,
                          mono: true,
                        },
                        {
                          label: 'Plan Name',
                          value: detail.encounter?.plan_name,
                        },
                        {
                          label: 'Authorization Status',
                          value: detail.encounter?.authorization_status,
                        },
                        {
                          label: 'Authorization Number',
                          value: detail.encounter?.authorization_number,
                          mono: true,
                        },
                      ]}
                    />
                  </section>

                  {/* 3. Safety / Screening */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      3. Safety & Pre-Exam Screening (5 Fields)
                    </h3>
                    <FieldGrid
                      items={[
                        {
                          label: 'Allergy Status',
                          value: detail.order.allergy_status,
                        },
                        {
                          label: 'Contrast Reaction History',
                          value: detail.order.contrast_reaction_history,
                        },
                        {
                          label: 'Pregnancy Screening Status',
                          value: detail.order.pregnancy_screening_status,
                        },
                        {
                          label: 'Accessibility Needs',
                          value: detail.order.accessibility_needs,
                        },
                        {
                          label: 'Transport Mode',
                          value: detail.order.transport_mode,
                        },
                      ]}
                    />
                  </section>

                  {/* 4. Order / Procedure */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      4. Order & Procedure Specification (20 Fields)
                    </h3>
                    <FieldGrid
                      items={[
                        {
                          label: 'Record ID',
                          value: detail.order.record_id,
                          mono: true,
                        },
                        {
                          label: 'Placer Order Number',
                          value: detail.order.placer_order_number,
                          mono: true,
                        },
                        {
                          label: 'Placer Assigning Authority',
                          value: detail.order.placer_assigning_authority,
                        },
                        {
                          label: 'Filler Order Number',
                          value: detail.order.filler_order_number,
                          mono: true,
                        },
                        {
                          label: 'Accession Number',
                          value: detail.order.accession_number,
                          mono: true,
                        },
                        {
                          label: 'Accession Issuer',
                          value: detail.order.accession_issuer,
                        },
                        {
                          label: 'Requested Procedure ID',
                          value: detail.order.requested_procedure_id,
                          mono: true,
                        },
                        {
                          label: 'Requested Procedure Code (CPT)',
                          value: detail.order.requested_procedure_code,
                          mono: true,
                        },
                        {
                          label: 'Procedure Description',
                          value: detail.order.requested_procedure_description,
                        },
                        {
                          label: 'Modality',
                          value: detail.order.modality,
                          mono: true,
                        },
                        { label: 'Body Site', value: detail.order.body_site },
                        { label: 'Laterality', value: detail.order.laterality },
                        {
                          label: 'Clinical Indication',
                          value: detail.order.clinical_indication,
                        },
                        { label: 'Priority', value: detail.order.priority },
                        {
                          label: 'Order Status',
                          value: detail.order.order_status,
                        },
                        {
                          label: 'Order DateTime',
                          value: formatDateTime(detail.order.order_date_time),
                        },
                        {
                          label: 'Ordering Provider ID',
                          value: detail.order.ordering_provider_id,
                          mono: true,
                        },
                        {
                          label: 'Ordering Provider Name',
                          value: detail.order.ordering_provider_name,
                        },
                        {
                          label: 'Referring Provider ID',
                          value: detail.order.referring_provider_id,
                          mono: true,
                        },
                        {
                          label: 'Referring Provider Name',
                          value: detail.order.referring_provider_name,
                        },
                      ]}
                    />
                  </section>

                  {/* 5. Scheduling / MWL */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      5. Scheduling & Modality Worklist (7 Fields)
                    </h3>
                    <FieldGrid
                      items={[
                        {
                          label: 'Scheduled DateTime',
                          value: formatDateTime(detail.order.scheduled_date_time),
                        },
                        {
                          label: 'Scheduled Location',
                          value: detail.order.scheduled_location,
                        },
                        {
                          label: 'Scheduled Station AE Title',
                          value: detail.order.scheduled_station_ae_title,
                          mono: true,
                        },
                        {
                          label: 'Scheduled Procedure Step ID',
                          value: detail.order.scheduled_procedure_step_id,
                          mono: true,
                        },
                        {
                          label: 'SPS Status',
                          value: detail.order.sps_status,
                          mono: true,
                        },
                        {
                          label: 'Contrast Planned',
                          value: detail.order.contrast_planned,
                        },
                        {
                          label: 'Protocol Name',
                          value: detail.order.protocol_name,
                          mono: true,
                        },
                      ]}
                    />
                  </section>

                  {/* 6. Execution / DICOM */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      6. Execution & DICOM PACS Linkage
                    </h3>
                    <FieldGrid
                      items={[
                        {
                          label: 'Study Instance UID',
                          value: detail.order.study_instance_uid,
                          mono: true,
                        },
                        {
                          label: 'Performed Start DateTime',
                          value: formatDateTime(
                            detail.order.performed_start_date_time
                          ),
                        },
                        {
                          label: 'Performed End DateTime',
                          value: formatDateTime(
                            detail.order.performed_end_date_time
                          ),
                        },
                        {
                          label: 'Technologist ID',
                          value: detail.order.technologist_id,
                          mono: true,
                        },
                        {
                          label: 'Result Status',
                          value: detail.order.result_status,
                        },
                        {
                          label: 'PACS Storage Tier',
                          value: detail.order.pacs_tier,
                          mono: true,
                        },
                        {
                          label: 'PACS Instance Count',
                          value: detail.order.pacs_instance_count,
                          mono: true,
                        },
                        {
                          label: 'PACS Last Synced',
                          value: formatDateTime(detail.order.pacs_last_synced_at),
                        },
                      ]}
                    />
                  </section>

                  {/* 7. Correlation / Audit + Report */}
                  <section className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      7. Correlation, Data Governance & Audit Trail
                    </h3>
                    <FieldGrid
                      items={[
                        {
                          label: 'Source System',
                          value: detail.order.source_system,
                          mono: true,
                        },
                        {
                          label: 'Correlation ID',
                          value: detail.order.correlation_id,
                          mono: true,
                        },
                        {
                          label: 'Last Updated DateTime',
                          value: formatDateTime(
                            detail.order.last_updated_date_time
                          ),
                        },
                        {
                          label: 'Data Classification',
                          value: detail.order.data_classification,
                        },
                      ]}
                    />

                    {detail.report && (
                      <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">
                            Report {detail.report.report_id} (
                            {detail.report.radiologist_name})
                          </span>
                          <ReportStatusBadge
                            status={detail.report.report_status}
                            critical={detail.report.critical_finding_flag}
                          />
                        </div>
                        <p className="mt-2 font-semibold text-slate-700">
                          Impression:
                        </p>
                        <p className="mt-0.5 whitespace-pre-wrap text-slate-700">
                          {detail.report.impression}
                        </p>
                      </div>
                    )}

                    {detail.audit_logs.length > 0 && (
                      <div className="mt-3 rounded-xl border border-slate-200 bg-white">
                        <div className="border-b border-slate-100 px-3.5 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Order Audit History ({detail.audit_logs.length})
                        </div>
                        <div className="divide-y divide-slate-100 text-xs">
                          {detail.audit_logs.map((log) => (
                            <div
                              key={log.id}
                              className="flex items-center justify-between gap-2 px-3.5 py-2"
                            >
                              <div>
                                <span className="font-mono font-bold text-slate-800">
                                  {log.event_type}
                                </span>{' '}
                                <span className="text-slate-600">
                                  {log.details}
                                </span>
                              </div>
                              <span className="shrink-0 text-[11px] text-slate-400">
                                {log.actor_username || 'system'} ·{' '}
                                {formatDateTime(log.created_at)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* New Order Slide-Over Drawer (Doctor / Admin · Multi-Exam under 1 MRN) */}
      {newOrderOpen && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setNewOrderOpen(false)}
          />
          <div className="relative z-50 flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-6 py-4 text-white">
              <div className="flex items-center gap-2">
                <ClipboardList className="h-5 w-5 text-sky-400" />
                <div>
                  <h2 className="text-base font-bold">
                    Place Imaging Order(s) under 1 MRN
                  </h2>
                  <p className="text-xs text-slate-400">
                    Each exam receives a unique ACC# &amp; StudyInstanceUID and
                    pushes to Orthanc Active MWL
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNewOrderOpen(false)}
                className="rounded-lg p-1 text-slate-300 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={handleCreateOrder}
              className="flex-1 space-y-4 overflow-y-auto p-6 text-xs"
            >
              {/* Patient (MRN) Selector */}
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Patient (MRN) *
                </label>
                <select
                  required
                  value={orderSafety.mrn}
                  onChange={(e) =>
                    setOrderSafety({ ...orderSafety, mrn: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">Select patient…</option>
                  {patients.map((pt) => (
                    <option key={pt.mrn} value={pt.mrn}>
                      {pt.mrn} — {pt.legal_family_name}, {pt.legal_given_name} (
                      {pt.administrative_sex}, {formatDate(pt.date_of_birth)})
                    </option>
                  ))}
                </select>

                {/* Non-blocking Existing Exam Count & ACCs Info Banner */}
                {orderSafety.mrn && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-950">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" />
                    <div>
                      <span className="font-semibold">
                        Existing exams for {orderSafety.mrn}:{' '}
                        {selectedPatientOption?.order_count ??
                          selectedPatientAccessions.length}
                      </span>
                      {selectedPatientAccessions.length > 0 ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {selectedPatientAccessions.map((acc) => (
                            <span
                              key={acc}
                              className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800 ring-1 ring-sky-200"
                            >
                              {acc}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="ml-1 text-sky-800">
                          (No prior imaging orders on record)
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {duplicateModalityBodyNotices.length > 0 && (
                  <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <div className="space-y-0.5">
                      <p className="font-semibold">
                        Similar active exam notice (non-blocking):
                      </p>
                      {duplicateModalityBodyNotices.map((msg) => (
                        <p key={msg}>{msg}</p>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* CPT Quick Presets (populates active exam card or quick-adds) */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <p className="font-bold uppercase tracking-wider text-slate-500">
                    CPT / Procedure Quick Presets (applies to Exam #
                    {activeExamIndex + 1})
                  </p>
                  <span className="text-[10px] text-slate-400">
                    Click preset to fill · click + to add as new exam
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {PROCEDURE_PRESETS.map((p) => {
                    const isSelected =
                      examItems[activeExamIndex]?.requested_procedure_code ===
                      p.code;
                    return (
                      <div
                        key={p.code}
                        className={`inline-flex items-center overflow-hidden rounded-md border transition ${
                          isSelected
                            ? 'border-sky-600 bg-sky-50 text-sky-800'
                            : 'border-slate-200 bg-slate-50 text-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => applyPreset(p)}
                          className="px-2 py-1 text-[11px] font-medium hover:bg-sky-100/60"
                        >
                          <span className="font-mono font-bold">
                            {p.modality}
                          </span>{' '}
                          {p.description}
                        </button>
                        <button
                          type="button"
                          title={`Add ${p.description} as a new exam card`}
                          onClick={() => addExamCard(p)}
                          className="border-l border-slate-200 px-1.5 py-1 text-sky-700 hover:bg-sky-100"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Multi-Exam Cards */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="font-bold uppercase tracking-wider text-slate-600">
                    Ordered Exams ({examItems.length})
                  </p>
                  <button
                    type="button"
                    onClick={() => addExamCard()}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-300 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Another Exam
                  </button>
                </div>

                {examItems.map((item, idx) => {
                  const isActive = idx === activeExamIndex;
                  return (
                    <div
                      key={item.id}
                      onClick={() => setActiveExamIndex(idx)}
                      className={`space-y-3 rounded-xl border p-4 transition ${
                        isActive
                          ? 'border-sky-400 bg-sky-50/20 shadow-sm'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                            Exam #{idx + 1}
                          </span>
                          <span className="text-[11px] font-medium text-slate-500">
                            Auto-assigned unique ACC# under{' '}
                            <span className="font-mono font-semibold text-slate-700">
                              {orderSafety.mrn || 'selected MRN'}
                            </span>
                          </span>
                        </div>
                        {examItems.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeExamCard(idx);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Trash2 className="h-3 w-3" />
                            Remove
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Modality *
                          </label>
                          <select
                            value={item.modality}
                            onChange={(e) =>
                              updateExamItem(idx, { modality: e.target.value })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                          >
                            <option value="CT">CT</option>
                            <option value="MR">MR</option>
                            <option value="US">US</option>
                            <option value="CR">CR</option>
                            <option value="DX">DX</option>
                            <option value="MG">MG</option>
                            <option value="PT">PT</option>
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            CPT Code
                          </label>
                          <input
                            value={item.requested_procedure_code}
                            onChange={(e) =>
                              updateExamItem(idx, {
                                requested_procedure_code: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Priority
                          </label>
                          <select
                            value={item.priority}
                            onChange={(e) =>
                              updateExamItem(idx, { priority: e.target.value })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                          >
                            <option value="Routine">Routine</option>
                            <option value="Urgent">Urgent</option>
                            <option value="STAT">STAT</option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block font-semibold text-slate-700">
                          Procedure Description *
                        </label>
                        <input
                          required
                          value={item.requested_procedure_description}
                          onChange={(e) =>
                            updateExamItem(idx, {
                              requested_procedure_description: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Body Site
                          </label>
                          <input
                            value={item.body_site}
                            onChange={(e) =>
                              updateExamItem(idx, { body_site: e.target.value })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Laterality
                          </label>
                          <select
                            value={item.laterality}
                            onChange={(e) =>
                              updateExamItem(idx, {
                                laterality: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                          >
                            <option value="Midline">Midline</option>
                            <option value="Bilateral">Bilateral</option>
                            <option value="Left">Left</option>
                            <option value="Right">Right</option>
                            <option value="N/A">N/A</option>
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Contrast Planned
                          </label>
                          <select
                            value={item.contrast_planned}
                            onChange={(e) =>
                              updateExamItem(idx, {
                                contrast_planned: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                          >
                            <option value="N">No (N)</option>
                            <option value="Y">Yes — IV/Oral (Y)</option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block font-semibold text-slate-700">
                          Clinical Indication
                        </label>
                        <textarea
                          rows={2}
                          value={item.clinical_indication}
                          onChange={(e) =>
                            updateExamItem(idx, {
                              clinical_indication: e.target.value,
                            })
                          }
                          placeholder="e.g. Acute dyspnea, rule out pulmonary embolism"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Scheduled Station AE Title
                          </label>
                          <input
                            value={item.scheduled_station_ae_title}
                            onChange={(e) =>
                              updateExamItem(idx, {
                                scheduled_station_ae_title: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block font-semibold text-slate-700">
                            Scheduled Date/Time
                          </label>
                          <input
                            type="datetime-local"
                            value={item.scheduled_date_time}
                            onChange={(e) =>
                              updateExamItem(idx, {
                                scheduled_date_time: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Shared Patient Safety Fields */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  Shared Patient Safety Screening (applied to all exams)
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block font-semibold text-slate-700">
                      Allergy Status
                    </label>
                    <input
                      value={orderSafety.allergy_status}
                      onChange={(e) =>
                        setOrderSafety({
                          ...orderSafety,
                          allergy_status: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-slate-700">
                      Contrast Rx History
                    </label>
                    <input
                      value={orderSafety.contrast_reaction_history}
                      onChange={(e) =>
                        setOrderSafety({
                          ...orderSafety,
                          contrast_reaction_history: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-slate-700">
                      Pregnancy Status
                    </label>
                    <select
                      value={orderSafety.pregnancy_screening_status}
                      onChange={(e) =>
                        setOrderSafety({
                          ...orderSafety,
                          pregnancy_screening_status: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
                    >
                      <option value="N/A">N/A</option>
                      <option value="Negative">Negative</option>
                      <option value="Pending">Pending</option>
                      <option value="Positive">Positive</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setNewOrderOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingOrder}
                  className="rounded-lg bg-sky-600 px-5 py-2 font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50"
                >
                  {submittingOrder
                    ? 'Placing Order(s)…'
                    : examItems.length > 1
                      ? `Place ${examItems.length} Orders & Sync MWL`
                      : 'Place Order & Sync MWL'}
                </button>
              </div>
            </form>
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
