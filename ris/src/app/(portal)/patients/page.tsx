'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Building2,
  Calendar,
  ChevronDown,
  Database,
  FileText,
  Filter,
  Languages,
  Mail,
  Phone,
  Plus,
  RotateCcw,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  EHR_SYNTHETIC_PATIENTS,
  INITIAL_NEW_PATIENT,
  type EhrPatientRecord,
} from '@/lib/ehr-patients';
import {
  AllergyBadge,
  ModalityBadge,
  OrderStatusBadge,
  PacsTierBadge,
  PriorityBadge,
  ReportStatusBadge,
  formatDate,
  formatDateTime,
  isPositiveAllergy,
} from '@/components/ClinicalBadges';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import { SortableHeader } from '@/components/SortableHeader';
import { ViewerButtons } from '@/components/ViewerButtons';
import {
  compareSortValues,
  toTimestamp,
  useTableSort,
  type SortValue,
} from '@/lib/table-sort';
import type {
  Encounter,
  Patient,
  PatientDetailResponse,
  SessionUser,
} from '@/lib/types';

interface PatientRow extends Patient {
  row_id?: number;
  order_count: number;
  last_order_date: string | null;
  latest_allergy_status: string | null;
  case_status: string;
  accession_numbers?: string[];
}

type PatientSortKey =
  | 'mrn'
  | 'name'
  | 'dob'
  | 'contact'
  | 'allergy'
  | 'case_status'
  | 'language'
  | 'orders'
  | 'history';

const PATIENT_SORT_ACCESSORS: Record<
  PatientSortKey,
  (pt: PatientRow) => SortValue
> = {
  mrn: (pt) => pt.mrn,
  name: (pt) => `${pt.legal_family_name}, ${pt.legal_given_name}`,
  dob: (pt) => toTimestamp(pt.date_of_birth),
  contact: (pt) => pt.mobile_phone || pt.email,
  allergy: (pt) => pt.latest_allergy_status || 'NKDA',
  case_status: (pt) => pt.case_status,
  language: (pt) =>
    `${pt.preferred_language || 'en'} ${pt.interpreter_required === 'Y' ? '1' : '0'}`,
  orders: (pt) => pt.order_count,
  history: (pt) => toTimestamp(pt.last_order_date) ?? pt.row_id ?? 0,
};

const PATIENT_DESC_FIRST_KEYS: readonly PatientSortKey[] = [
  'dob',
  'orders',
  'history',
];

function defaultPatientComparator(a: PatientRow, b: PatientRow): number {
  return (
    (b.row_id ?? 0) - (a.row_id ?? 0) ||
    compareSortValues(
      toTimestamp(a.last_order_date),
      toTimestamp(b.last_order_date),
      'desc'
    )
  );
}

function computeAge(dob: string | null | undefined): number | null {
  if (!dob) return null;
  const parsed = new Date(dob);
  if (Number.isNaN(parsed.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - parsed.getFullYear();
  const m = today.getMonth() - parsed.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < parsed.getDate())) {
    age--;
  }
  return age >= 0 ? age : null;
}

export default function PatientsPage() {
  const router = useRouter();
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [interpreter, setInterpreter] = useState('');
  const [sexFilter, setSexFilter] = useState('');
  const [languageFilter, setLanguageFilter] = useState('');
  const [allergyFilter, setAllergyFilter] = useState('');
  const [payerFilter, setPayerFilter] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [caseStatusFilter, setCaseStatusFilter] = useState('');
  const [ageMin, setAgeMin] = useState('');
  const [ageMax, setAgeMax] = useState('');
  const [payerByMrn, setPayerByMrn] = useState<Record<string, string[]>>({});
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);

  const [selectedMrn, setSelectedMrn] = useState<string | null>(null);
  const [detail, setDetail] = useState<PatientDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [ehrDropdownOpen, setEhrDropdownOpen] = useState(false);
  const ehrDropdownRef = useRef<HTMLDivElement | null>(null);
  const [newPatient, setNewPatient] = useState<EhrPatientRecord>({
    ...INITIAL_NEW_PATIENT,
  });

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

  const fetchPatients = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (interpreter) qs.set('interpreter', interpreter);
      const res = await fetch(`/api/patients?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        setPatients(json.patients || []);
      }
    } finally {
      setLoading(false);
    }
  }, [search, interpreter]);

  useEffect(() => {
    const t = setTimeout(fetchPatients, 200);
    return () => clearTimeout(t);
  }, [fetchPatients]);

  useEffect(() => {
    if (currentUser?.role !== 'ADMIN' && currentUser?.role !== 'DOCTOR') {
      return;
    }
    fetch('/api/encounters', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { encounters?: Encounter[] } | null) => {
        if (!json?.encounters) return;
        const map: Record<string, string[]> = {};
        for (const enc of json.encounters) {
          if (!enc.mrn || !enc.payer_name) continue;
          const list = map[enc.mrn] || [];
          if (!list.includes(enc.payer_name)) {
            list.push(enc.payer_name);
          }
          map[enc.mrn] = list;
        }
        setPayerByMrn(map);
      })
      .catch(() => {});
  }, [currentUser]);

  const languageOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of patients) {
      if (p.preferred_language) set.add(p.preferred_language.toLowerCase());
    }
    return Array.from(set).sort();
  }, [patients]);

  const cityOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of patients) {
      if (p.city) set.add(p.city.trim());
    }
    return Array.from(set).sort();
  }, [patients]);

  const allergyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of patients) {
      if (p.latest_allergy_status && isPositiveAllergy(p.latest_allergy_status)) {
        set.add(p.latest_allergy_status.trim());
      }
    }
    return Array.from(set).sort();
  }, [patients]);

  const payerOptions = useMemo(() => {
    const set = new Set<string>();
    for (const list of Object.values(payerByMrn)) {
      for (const payer of list) set.add(payer);
    }
    return Array.from(set).sort();
  }, [payerByMrn]);

  const caseStatusOptions = useMemo(() => {
    const base = [
      'Ordered',
      'Scheduled',
      'Arrived',
      'In Progress',
      'Completed',
      'Cancelled',
      'No Orders',
    ];
    const set = new Set<string>(base);
    for (const pt of patients) {
      if (pt.case_status) set.add(pt.case_status.trim());
    }
    return Array.from(set);
  }, [patients]);

  const filteredPatients = useMemo(() => {
    const minAgeNum = ageMin.trim() ? Number(ageMin.trim()) : null;
    const maxAgeNum = ageMax.trim() ? Number(ageMax.trim()) : null;
    return patients.filter((pt) => {
      if (
        sexFilter &&
        (pt.administrative_sex || '').toUpperCase() !== sexFilter
      ) {
        return false;
      }
      if (
        languageFilter &&
        (pt.preferred_language || '').toLowerCase() !== languageFilter
      ) {
        return false;
      }
      if (allergyFilter === 'NKDA') {
        if (isPositiveAllergy(pt.latest_allergy_status)) return false;
      } else if (allergyFilter === 'POSITIVE') {
        if (!isPositiveAllergy(pt.latest_allergy_status)) return false;
      } else if (allergyFilter) {
        if (
          (pt.latest_allergy_status || '').trim().toLowerCase() !==
          allergyFilter.toLowerCase()
        ) {
          return false;
        }
      }
      if (payerFilter) {
        const ptPayers = payerByMrn[pt.mrn] || [];
        if (!ptPayers.includes(payerFilter)) return false;
      }
      if (
        cityFilter &&
        (pt.city || '').trim().toLowerCase() !== cityFilter.toLowerCase()
      ) {
        return false;
      }
      if (
        caseStatusFilter &&
        (pt.case_status || 'No Orders').trim().toLowerCase() !==
          caseStatusFilter.toLowerCase()
      ) {
        return false;
      }
      if (minAgeNum !== null || maxAgeNum !== null) {
        const age = computeAge(pt.date_of_birth);
        if (age === null) return false;
        if (minAgeNum !== null && !Number.isNaN(minAgeNum) && age < minAgeNum) {
          return false;
        }
        if (maxAgeNum !== null && !Number.isNaN(maxAgeNum) && age > maxAgeNum) {
          return false;
        }
      }
      return true;
    });
  }, [
    patients,
    sexFilter,
    languageFilter,
    allergyFilter,
    payerFilter,
    payerByMrn,
    cityFilter,
    caseStatusFilter,
    ageMin,
    ageMax,
  ]);

  const {
    sortedRows: sortedPatients,
    sortKey,
    sortDirection,
    onSort,
  } = useTableSort(filteredPatients, {
    accessors: PATIENT_SORT_ACCESSORS,
    initialKey: null,
    defaultComparator: defaultPatientComparator,
    descFirstKeys: PATIENT_DESC_FIRST_KEYS,
  });

  const hasActiveFilters = Boolean(
    search.trim() ||
      interpreter ||
      sexFilter ||
      languageFilter ||
      allergyFilter ||
      payerFilter ||
      cityFilter ||
      caseStatusFilter ||
      ageMin.trim() ||
      ageMax.trim()
  );

  function clearFilters() {
    setSearch('');
    setInterpreter('');
    setSexFilter('');
    setLanguageFilter('');
    setAllergyFilter('');
    setPayerFilter('');
    setCityFilter('');
    setCaseStatusFilter('');
    setAgeMin('');
    setAgeMax('');
  }

  async function openPatientDrawer(mrn: string) {
    setSelectedMrn(mrn);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/patients/${encodeURIComponent(mrn)}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        setDetail(json as PatientDetailResponse);
      }
    } finally {
      setDetailLoading(false);
    }
  }

  useEffect(() => {
    if (!ehrDropdownOpen) return;

    function handleMouseDown(event: MouseEvent) {
      if (
        ehrDropdownRef.current &&
        !ehrDropdownRef.current.contains(event.target as Node)
      ) {
        setEhrDropdownOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setEhrDropdownOpen(false);
      }
    }

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [ehrDropdownOpen]);

  function closeCreateModal() {
    setEhrDropdownOpen(false);
    setCreateOpen(false);
  }

  function handleSelectEhrPatient(ehrPt: EhrPatientRecord) {
    setNewPatient({ ...ehrPt });
    setEhrDropdownOpen(false);
    pushToast({
      type: 'info',
      title: `Loaded ${ehrPt.legal_given_name} ${ehrPt.legal_family_name} from EHR`,
      description: `MRN: ${ehrPt.mrn}`,
    });
  }

  async function handleCreatePatient(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await fetch('/api/patients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newPatient),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Could not register patient',
          description: json.error || 'Request failed',
        });
        return;
      }
      pushToast({
        type: 'success',
        title: `Registered ${json.patient.legal_given_name} ${json.patient.legal_family_name}`,
        description: `MRN: ${json.patient.mrn}`,
      });
      closeCreateModal();
      setNewPatient({ ...INITIAL_NEW_PATIENT });
      fetchPatients();
    } finally {
      setCreating(false);
    }
  }

  const canCreate =
    currentUser?.role === 'ADMIN' || currentUser?.role === 'DOCTOR';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Patient Directory & Longitudinal History
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Search patients by MRN, legal name, or phone; inspect allergies,
            encounters, and prior imaging
          </p>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-700"
          >
            <UserPlus className="h-4 w-4" />
            Register Patient
          </button>
        )}
      </div>

      {/* Multi-Column Filter Bar */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search MRN, patient name, phone, or email…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </div>
          <select
            value={interpreter}
            onChange={(e) => setInterpreter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
          >
            <option value="">All Language Needs</option>
            <option value="Y">Interpreter Required (Y)</option>
            <option value="N">No Interpreter (N)</option>
          </select>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            <span>
              {filteredPatients.length} of {patients.length} patients
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-4 xl:grid-cols-8">
          <div>
            <label className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              <Filter className="h-2.5 w-2.5" />
              Sex
            </label>
            <select
              value={sexFilter}
              onChange={(e) => setSexFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="">All Sexes</option>
              <option value="F">Female (F)</option>
              <option value="M">Male (M)</option>
              <option value="O">Other (O)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Pref. Language
            </label>
            <select
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs uppercase text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="">All Languages</option>
              {languageOptions.map((lang) => (
                <option key={lang} value={lang}>
                  {lang.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Allergy Status
            </label>
            <select
              value={allergyFilter}
              onChange={(e) => setAllergyFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="">All Allergies</option>
              <option value="NKDA">NKDA / None</option>
              <option value="POSITIVE">Positive Allergy Alert</option>
              {allergyOptions.map((alg) => (
                <option key={alg} value={alg}>
                  {alg}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Payer
            </label>
            <select
              value={payerFilter}
              onChange={(e) => setPayerFilter(e.target.value)}
              disabled={payerOptions.length === 0}
              title={
                payerOptions.length === 0
                  ? 'Payer directory available to Admin & Ordering Physicians'
                  : 'Filter by encounter payer'
              }
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
            >
              <option value="">
                {payerOptions.length === 0 ? 'All Payers' : 'All Payers'}
              </option>
              {payerOptions.map((payer) => (
                <option key={payer} value={payer}>
                  {payer}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              City
            </label>
            <select
              value={cityFilter}
              onChange={(e) => setCityFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="">All Cities</option>
              {cityOptions.map((city) => (
                <option key={city} value={city}>
                  {city}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Case Status
            </label>
            <select
              value={caseStatusFilter}
              onChange={(e) => setCaseStatusFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="">All Case Statuses</option>
              {caseStatusOptions.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Age Min
            </label>
            <input
              type="number"
              min={0}
              max={130}
              value={ageMin}
              onChange={(e) => setAgeMin(e.target.value)}
              placeholder="0"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Age Max
            </label>
            <input
              type="number"
              min={0}
              max={130}
              value={ageMax}
              onChange={(e) => setAgeMax(e.target.value)}
              placeholder="120"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Patients Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <SortableHeader
                  label="MRN"
                  columnKey="mrn"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Patient Name"
                  columnKey="name"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="DOB / Sex"
                  columnKey="dob"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Contact"
                  columnKey="contact"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Safety / Allergy"
                  columnKey="allergy"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Case Status"
                  columnKey="case_status"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Language"
                  columnKey="language"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="Orders"
                  columnKey="orders"
                  activeKey={sortKey}
                  direction={sortDirection}
                  onSort={onSort}
                  className="px-4 py-3"
                />
                <SortableHeader
                  label="History"
                  columnKey="history"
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
                    colSpan={9}
                    className="px-4 py-10 text-center text-sm text-slate-400"
                  >
                    Loading patient directory…
                  </td>
                </tr>
              ) : filteredPatients.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-10 text-center text-sm text-slate-400"
                  >
                    No patients matched your current filters.
                  </td>
                </tr>
              ) : (
                sortedPatients.map((pt) => {
                  const age = computeAge(pt.date_of_birth);
                  const ptPayers = payerByMrn[pt.mrn] || [];
                  return (
                  <tr
                    key={pt.mrn}
                    onClick={() => openPatientDrawer(pt.mrn)}
                    className="cursor-pointer transition hover:bg-sky-50/50"
                  >
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-bold text-sky-700">
                      {pt.mrn}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">
                        {pt.legal_family_name}, {pt.legal_given_name}
                      </p>
                      <p className="text-xs text-slate-400">
                        {pt.city}, {pt.state_region}
                        {ptPayers.length > 0 && (
                          <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {ptPayers[0]}
                          </span>
                        )}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-700">
                      <p>
                        {formatDate(pt.date_of_birth)}
                        {age !== null && (
                          <span className="ml-1 font-semibold text-slate-500">
                            ({age}y)
                          </span>
                        )}
                      </p>
                      <p className="text-slate-400">
                        Sex: {pt.administrative_sex || '—'} ·{' '}
                        {pt.patient_status || 'Active'}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                      <p>{pt.mobile_phone || '—'}</p>
                      <p className="max-w-[180px] truncate text-slate-400">
                        {pt.email || ''}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <AllergyBadge allergy={pt.latest_allergy_status} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <OrderStatusBadge status={pt.case_status} />
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs">
                      <span className="font-mono uppercase text-slate-700">
                        {pt.preferred_language || 'en'}
                      </span>
                      {pt.interpreter_required === 'Y' && (
                        <span className="ml-1.5 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 ring-1 ring-amber-300">
                          <Languages className="h-3 w-3" />
                          INTERPRETER
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
                          {pt.order_count} {pt.order_count === 1 ? 'exam' : 'exams'}
                        </span>
                        {pt.last_order_date && (
                          <span className="text-[11px] text-slate-400">
                            {formatDate(pt.last_order_date)}
                          </span>
                        )}
                      </div>
                      {pt.accession_numbers && pt.accession_numbers.length > 0 && (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {pt.accession_numbers.slice(0, 2).map((acc) => (
                            <span
                              key={acc}
                              className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800 ring-1 ring-sky-200"
                            >
                              {acc}
                            </span>
                          ))}
                          {pt.accession_numbers.length > 2 && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                              +{pt.accession_numbers.length - 2} more
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {canCreate && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              router.push(
                                `/orders?newOrderMrn=${encodeURIComponent(pt.mrn)}`
                              );
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700"
                          >
                            <Plus className="h-3 w-3" />
                            New Exam
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openPatientDrawer(pt.mrn);
                          }}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Inspect
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Longitudinal History Slide-Over Drawer */}
      {selectedMrn && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => setSelectedMrn(null)}
          />
          <div className="relative z-50 flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-900 px-6 py-4 text-white">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-mono text-xs text-sky-300">
                    MRN: {selectedMrn}
                  </p>
                  {detail && (
                    <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-bold text-sky-200 ring-1 ring-sky-400/40">
                      1 MRN · {detail.orders.length}{' '}
                      {detail.orders.length === 1 ? 'Exam' : 'Exams'} / ACCs
                    </span>
                  )}
                </div>
                <h2 className="text-lg font-bold">
                  {detail
                    ? `${detail.patient.legal_given_name} ${detail.patient.legal_family_name}`
                    : 'Loading Patient Record…'}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {canCreate && (
                  <button
                    type="button"
                    onClick={() =>
                      router.push(
                        `/orders?newOrderMrn=${encodeURIComponent(selectedMrn)}`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Order New Exam
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedMrn(null)}
                  className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto p-6">
              {detailLoading || !detail ? (
                <p className="py-12 text-center text-sm text-slate-500">
                  Loading longitudinal patient imaging history…
                </p>
              ) : (
                <>
                  {/* Demographics & Emergency Contact */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                      <h3 className="mb-2.5 flex items-center gap-1.5 font-bold uppercase tracking-wider text-slate-600">
                        <Users className="h-3.5 w-3.5 text-sky-600" />
                        Demographics & Contact
                      </h3>
                      <dl className="space-y-1.5 text-slate-700">
                        <div className="flex justify-between">
                          <dt className="text-slate-500">DOB / Sex</dt>
                          <dd className="font-medium">
                            {formatDate(detail.patient.date_of_birth)} ·{' '}
                            {detail.patient.administrative_sex || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Phone</dt>
                          <dd className="flex items-center gap-1 font-medium">
                            <Phone className="h-3 w-3 text-slate-400" />
                            {detail.patient.mobile_phone || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Email</dt>
                          <dd className="flex items-center gap-1 font-medium">
                            <Mail className="h-3 w-3 text-slate-400" />
                            {detail.patient.email || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Address</dt>
                          <dd className="text-right font-medium">
                            {detail.patient.address_line1},{' '}
                            {detail.patient.city}, {detail.patient.state_region}{' '}
                            {detail.patient.postal_code}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Language</dt>
                          <dd className="font-medium uppercase">
                            {detail.patient.preferred_language || 'en'}{' '}
                            {detail.patient.interpreter_required === 'Y'
                              ? '(Interpreter Required)'
                              : ''}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                      <h3 className="mb-2.5 flex items-center gap-1.5 font-bold uppercase tracking-wider text-slate-600">
                        <Building2 className="h-3.5 w-3.5 text-indigo-600" />
                        Emergency Contact & MPI
                      </h3>
                      <dl className="space-y-1.5 text-slate-700">
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Contact Name</dt>
                          <dd className="font-medium">
                            {detail.patient.emergency_contact_name || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Relationship</dt>
                          <dd className="font-medium">
                            {detail.patient.emergency_contact_relationship ||
                              '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Emergency Phone</dt>
                          <dd className="font-medium">
                            {detail.patient.emergency_contact_phone || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Authority</dt>
                          <dd className="font-mono">
                            {detail.patient.assigning_authority || 'METRO_HOSP_MPI'}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-slate-500">Status</dt>
                          <dd className="font-semibold text-emerald-700">
                            {detail.patient.patient_status || 'Active'}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>

                  {/* Encounters */}
                  <div>
                    <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                      <Calendar className="h-3.5 w-3.5 text-emerald-600" />
                      Clinical Encounters ({detail.encounters.length})
                    </h3>
                    <div className="space-y-2">
                      {detail.encounters.map((enc) => (
                        <div
                          key={enc.encounter_id}
                          className="rounded-lg border border-slate-200 bg-white p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="font-mono font-bold text-slate-900">
                                {enc.encounter_id}
                              </span>
                              <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">
                                {enc.patient_class} · {enc.encounter_status}
                              </span>
                            </div>
                            <span className="text-slate-500">
                              {formatDateTime(enc.encounter_start)}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
                            <span>
                              Facility: <strong>{enc.facility_name}</strong> (
                              {enc.current_location})
                            </span>
                            <span>
                              Attending: {enc.attending_provider_name}
                            </span>
                            <span>
                              Payer: {enc.payer_name} · Auth:{' '}
                              <strong>{enc.authorization_status}</strong> (
                              {enc.authorization_number || 'N/A'})
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Radiology Orders */}
                  <div>
                    <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                      Longitudinal Imaging Orders ({detail.orders.length})
                    </h3>
                    <div className="space-y-2.5">
                      {detail.orders.map((ord) => (
                        <div
                          key={ord.record_id}
                          className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <ModalityBadge modality={ord.modality} />
                                <span className="text-sm font-bold text-slate-900">
                                  {ord.requested_procedure_description}
                                </span>
                                <PriorityBadge priority={ord.priority} />
                              </div>
                              <p className="mt-1 font-mono text-xs text-slate-500">
                                {ord.record_id} · ACC: {ord.accession_number} ·{' '}
                                {formatDateTime(ord.order_date_time)}
                              </p>
                              {ord.clinical_indication && (
                                <p className="mt-1 text-xs text-slate-600">
                                  Indication: {ord.clinical_indication}
                                </p>
                              )}
                            </div>
                            <div className="flex flex-col items-end gap-1.5">
                              <div className="flex items-center gap-1.5">
                                <OrderStatusBadge status={ord.order_status} />
                                <PacsTierBadge
                                  tier={ord.pacs_tier}
                                  instanceCount={ord.pacs_instance_count}
                                />
                              </div>
                              <ViewerButtons
                                pacsTier={ord.pacs_tier}
                                viewerUrls={ord.viewer_urls}
                                compact
                              />
                            </div>
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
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
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Radiology Reports */}
                  <div>
                    <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                      <FileText className="h-3.5 w-3.5 text-sky-600" />
                      Diagnostic Reports ({detail.reports.length})
                    </h3>
                    {detail.reports.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
                        No radiology reports finalized for this patient yet.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {detail.reports.map((rep) => (
                          <div
                            key={rep.report_id}
                            className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-slate-900">
                                  {rep.report_id}
                                </span>
                                <span className="font-mono text-slate-500">
                                  ACC: {rep.accession_number}
                                </span>
                                <ReportStatusBadge
                                  status={rep.report_status}
                                  critical={rep.critical_finding_flag}
                                />
                              </div>
                              <span className="text-slate-500">
                                {rep.radiologist_name} ·{' '}
                                {formatDateTime(rep.signed_date_time)}
                              </span>
                            </div>
                            <p className="mt-2 font-semibold text-slate-800">
                              Impression:
                            </p>
                            <p className="mt-0.5 whitespace-pre-wrap text-slate-700">
                              {rep.impression || '—'}
                            </p>
                            <p className="mt-2 font-semibold text-slate-800">
                              Findings:
                            </p>
                            <p className="mt-0.5 whitespace-pre-wrap text-slate-600">
                              {rep.findings || '—'}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Register Patient Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-slate-900">
                Register New Patient
              </h2>
              <div className="flex items-center gap-2">
                <div className="relative" ref={ehrDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setEhrDropdownOpen((prev) => !prev)}
                    aria-expanded={ehrDropdownOpen}
                    aria-haspopup="listbox"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                  >
                    <Database className="h-3.5 w-3.5" />
                    Load from EHR
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${
                        ehrDropdownOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {ehrDropdownOpen && (
                    <div
                      role="listbox"
                      aria-label="EHR Patients"
                      className="absolute right-0 top-full z-20 mt-1.5 max-h-56 w-72 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl"
                    >
                      <div className="border-b border-slate-100 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        Select EHR Patient ({EHR_SYNTHETIC_PATIENTS.length})
                      </div>
                      {EHR_SYNTHETIC_PATIENTS.map((ehrPt) => {
                        const isSelected = newPatient.mrn === ehrPt.mrn;
                        return (
                          <button
                            key={ehrPt.mrn}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onClick={() => handleSelectEhrPatient(ehrPt)}
                            className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs transition-colors ${
                              isSelected
                                ? 'bg-sky-50 font-semibold text-sky-700'
                                : 'text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <span className="truncate font-medium">
                              {ehrPt.legal_given_name} {ehrPt.legal_family_name}
                            </span>
                            <span className="ml-2 shrink-0 font-mono text-[11px] text-slate-400">
                              {ehrPt.mrn}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={closeCreateModal}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <form onSubmit={handleCreatePatient} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    MRN *
                  </label>
                  <input
                    required
                    value={newPatient.mrn}
                    onChange={(e) =>
                      setNewPatient({ ...newPatient, mrn: e.target.value })
                    }
                    placeholder="MRN-900123"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Given Name *
                  </label>
                  <input
                    required
                    value={newPatient.legal_given_name}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        legal_given_name: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Family Name *
                  </label>
                  <input
                    required
                    value={newPatient.legal_family_name}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        legal_family_name: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    DOB
                  </label>
                  <input
                    type="date"
                    value={newPatient.date_of_birth}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        date_of_birth: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Sex
                  </label>
                  <select
                    value={newPatient.administrative_sex}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        administrative_sex: e.target
                          .value as EhrPatientRecord['administrative_sex'],
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  >
                    <option value="F">F</option>
                    <option value="M">M</option>
                    <option value="O">O</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Language
                  </label>
                  <input
                    value={newPatient.preferred_language}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        preferred_language: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Interpreter
                  </label>
                  <select
                    value={newPatient.interpreter_required}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        interpreter_required: e.target
                          .value as EhrPatientRecord['interpreter_required'],
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  >
                    <option value="N">No</option>
                    <option value="Y">Yes</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Mobile Phone
                  </label>
                  <input
                    value={newPatient.mobile_phone}
                    onChange={(e) =>
                      setNewPatient({
                        ...newPatient,
                        mobile_phone: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Email
                  </label>
                  <input
                    type="email"
                    value={newPatient.email}
                    onChange={(e) =>
                      setNewPatient({ ...newPatient, email: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={closeCreateModal}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {creating ? 'Saving…' : 'Register Patient'}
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
