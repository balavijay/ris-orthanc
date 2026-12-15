'use client';

import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { PacsTier, UserRole } from '@/lib/types';

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-');
    return `${m}/${d}/${y}`;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });
}

export function PriorityBadge({ priority }: { priority: string | null | undefined }) {
  const val = (priority || 'Routine').trim();
  if (val.toUpperCase() === 'STAT') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white shadow-sm ring-1 ring-red-700/40">
        <span className="h-1.5 w-1.5 animate-ping rounded-full bg-white" />
        STAT
      </span>
    );
  }
  if (val.toLowerCase() === 'urgent') {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-800 ring-1 ring-amber-300">
        Urgent
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200">
      {val}
    </span>
  );
}

export function OrderStatusBadge({ status }: { status: string | null | undefined }) {
  const val = (status || 'Unknown').trim();
  switch (val) {
    case 'Completed':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          Completed
        </span>
      );
    case 'In Progress':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-700 ring-1 ring-sky-200">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" />
          In Progress
        </span>
      );
    case 'Arrived':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-300">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
          Arrived
        </span>
      );
    case 'Scheduled':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200">
          <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
          Scheduled
        </span>
      );
    case 'Ordered':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
          Ordered
        </span>
      );
    case 'Cancelled':
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200">
          <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
          Cancelled
        </span>
      );
    case 'No Orders':
      return (
        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500 ring-1 ring-slate-200">
          No Orders
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
          {val}
        </span>
      );
  }
}

export function ReportStatusBadge({
  status,
  critical,
}: {
  status: string | null | undefined;
  critical?: number | boolean | null;
}) {
  const val = (status || 'Pending').trim();
  let badge: React.ReactNode;
  if (val === 'Final') {
    badge = (
      <span className="inline-flex items-center rounded-md bg-emerald-100/80 px-2 py-0.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-300">
        Final
      </span>
    );
  } else if (val === 'Preliminary') {
    badge = (
      <span className="inline-flex items-center rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-300">
        Preliminary
      </span>
    );
  } else if (val === 'Draft') {
    badge = (
      <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-300">
        Draft
      </span>
    );
  } else {
    badge = (
      <span className="inline-flex items-center rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700 ring-1 ring-sky-200">
        {val}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      {badge}
      {Boolean(critical) && (
        <span
          title="Critical Finding Flagged"
          className="inline-flex items-center gap-0.5 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white"
        >
          <AlertTriangle className="h-2.5 w-2.5" />
          CRIT
        </span>
      )}
    </span>
  );
}

export function PacsTierBadge({
  tier,
  instanceCount,
}: {
  tier: PacsTier | string | null | undefined;
  instanceCount?: number | null;
}) {
  const normalized = (tier || 'NONE').toUpperCase();
  if (normalized === 'ACTIVE') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-cyan-50 px-2 py-0.5 text-xs font-semibold text-cyan-800 ring-1 ring-cyan-300">
        <Database className="h-3 w-3 text-emerald-600" />
        ACTIVE
        {typeof instanceCount === 'number' && instanceCount > 0 && (
          <span className="ml-0.5 rounded bg-cyan-100 px-1 text-[10px] font-mono text-cyan-900">
            {instanceCount}
          </span>
        )}
      </span>
    );
  }
  if (normalized === 'ARCHIVE') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800 ring-1 ring-violet-300">
        <Database className="h-3 w-3 text-violet-600" />
        ARCHIVE
        {typeof instanceCount === 'number' && instanceCount > 0 && (
          <span className="ml-0.5 rounded bg-violet-100 px-1 text-[10px] font-mono text-violet-900">
            {instanceCount}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500 ring-1 ring-slate-200">
      NONE
    </span>
  );
}

export function isPositiveAllergy(allergy: string | null | undefined): boolean {
  if (!allergy) return false;
  const lower = allergy.trim().toLowerCase();
  return (
    lower !== '' &&
    lower !== 'nkda' &&
    lower !== 'none' &&
    lower !== 'no known drug allergies' &&
    lower !== 'no known allergies'
  );
}

export function AllergyBadge({
  allergy,
  contrastReaction,
}: {
  allergy: string | null | undefined;
  contrastReaction?: string | null | undefined;
}) {
  const hasAllergy = isPositiveAllergy(allergy);
  const hasContrastRx =
    Boolean(contrastReaction) &&
    !['none', 'no', 'n/a', 'negative'].includes(
      (contrastReaction || '').trim().toLowerCase()
    );

  if (!hasAllergy && !hasContrastRx) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
        <CheckCircle2 className="h-3 w-3" />
        {allergy || 'NKDA'}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-400">
      <ShieldAlert className="h-3.5 w-3.5 text-red-600" />
      {allergy || 'Allergy Alert'}
      {hasContrastRx && (
        <span className="ml-1 rounded bg-red-600 px-1 text-[10px] font-bold text-white">
          CONTRAST RX
        </span>
      )}
    </span>
  );
}

export function PregnancyBadge({
  status,
}: {
  status: string | null | undefined;
}) {
  const val = (status || 'N/A').trim();
  const isPositiveOrPending =
    val.toLowerCase().includes('pos') || val.toLowerCase().includes('pending');
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ${
        isPositiveOrPending
          ? 'bg-rose-50 text-rose-800 ring-rose-300 font-semibold'
          : 'bg-slate-100 text-slate-700 ring-slate-200'
      }`}
    >
      Preg: {val}
    </span>
  );
}

export function ModalityBadge({ modality }: { modality: string }) {
  const m = (modality || '').toUpperCase();
  const palette: Record<string, string> = {
    CT: 'bg-blue-50 text-blue-800 ring-blue-200',
    MR: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
    US: 'bg-teal-50 text-teal-800 ring-teal-200',
    CR: 'bg-slate-100 text-slate-800 ring-slate-300',
    DX: 'bg-slate-100 text-slate-800 ring-slate-300',
    MG: 'bg-pink-50 text-pink-800 ring-pink-200',
    PT: 'bg-purple-50 text-purple-800 ring-purple-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-xs font-bold ring-1 ${
        palette[m] || 'bg-slate-100 text-slate-800 ring-slate-200'
      }`}
    >
      {m || '—'}
    </span>
  );
}

export function RoleBadge({ role }: { role: UserRole | string }) {
  const map: Record<string, string> = {
    ADMIN: 'bg-slate-800 text-white ring-slate-700',
    RADIOLOGIST: 'bg-sky-700 text-white ring-sky-600',
    DOCTOR: 'bg-emerald-700 text-white ring-emerald-600',
    TECHNOLOGIST: 'bg-indigo-700 text-white ring-indigo-600',
    SCHEDULING_COORDINATOR: 'bg-teal-700 text-white ring-teal-600',
  };
  const label =
    role === 'SCHEDULING_COORDINATOR' ? 'Scheduling Coordinator' : role;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider ring-1 ${
        map[role] || 'bg-slate-700 text-white'
      }`}
    >
      <Sparkles className="h-2.5 w-2.5 opacity-80" />
      {label}
    </span>
  );
}
