'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowUpRight,
  Bot,
  Building2,
  ClipboardList,
  Database,
  Droplets,
  FileClock,
  Network,
  RefreshCw,
  Server,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { formatDateTime } from '@/components/ClinicalBadges';
import type { DashboardResponse, PacsServerHealth } from '@/lib/types';

function PacsNodeCard({ server }: { server: PacsServerHealth }) {
  const isArchive = server.tier === 'ARCHIVE';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-lg ${
              isArchive
                ? 'bg-violet-50 text-violet-700'
                : 'bg-cyan-50 text-cyan-700'
            }`}
          >
            <Server className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Orthanc {isArchive ? 'Archive' : 'Active'}
              </h3>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  server.online
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                    : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    server.online ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {server.online ? 'Online' : 'Offline'}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-xs text-slate-500">
              {server.dicomAet || (isArchive ? 'ORTHANC_ARCHIVE' : 'ORTHANC_ACTIVE')} ·{' '}
              {server.publicUrl}
            </p>
          </div>
        </div>
        <a
          href={`${server.publicUrl}/ui/app/`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
        >
          OE2
          <ArrowUpRight className="h-3.5 w-3.5" />
        </a>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-xs">
        <div>
          <p className="text-slate-400">Live Studies</p>
          <p className="mt-0.5 font-mono text-sm font-bold text-slate-900">
            {server.online ? (server.studyCount ?? 0) : '—'}
          </p>
        </div>
        <div>
          <p className="text-slate-400">Instances</p>
          <p className="mt-0.5 font-mono text-sm font-bold text-slate-900">
            {server.online ? (server.instanceCount ?? 0) : '—'}
          </p>
        </div>
        <div>
          <p className="text-slate-400">Compression</p>
          <p className="mt-0.5 font-semibold text-slate-700">
            {server.storageCompression === null
              ? isArchive
                ? 'Enabled'
                : 'Disabled'
              : server.storageCompression
                ? 'Enabled'
                : 'Disabled'}
          </p>
        </div>
      </div>

      {!server.online && server.error && (
        <p className="mt-2.5 truncate rounded bg-amber-50 px-2.5 py-1 font-mono text-[11px] text-amber-800">
          {server.error}
        </p>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/dashboard', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to load dashboard');
      }
      setData(json as DashboardResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const maxModality = Math.max(
    ...(data?.modalityBreakdown.map((m) => m.count) || [1]),
    1
  );
  const maxFacility = Math.max(
    ...(data?.facilityBreakdown.map((f) => f.count) || [1]),
    1
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Executive Clinical & PACS Dashboard
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Real-time overview of radiology orders, reading queues, and dual-tier
            Orthanc PACS storage
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/orders"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
          >
            View All Orders
          </Link>
          <button
            type="button"
            onClick={loadDashboard}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* 6 Primary Executive KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Total Orders
            </span>
            <ClipboardList className="h-4 w-4 text-slate-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {data ? data.kpis.totalOrders : '—'}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {data
              ? `${data.kpis.completedOrders} completed · ${data.kpis.scheduledOrders} sched`
              : 'Loading…'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Pending Reads
            </span>
            <FileClock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-700">
            {data ? data.kpis.pendingReads : '—'}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {data
              ? `${data.kpis.criticalFindings} critical findings flagged`
              : 'Loading…'}
          </p>
        </div>

        <div className="rounded-xl border border-red-200 bg-red-50/40 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-red-700">
              STAT Exams
            </span>
            <Zap className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-red-700">
            {data ? data.kpis.statExams : '—'}
          </p>
          <p className="mt-1 text-[11px] text-red-600/80">
            Immediate clinical priority
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Contrast Studies
            </span>
            <Droplets className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {data ? data.kpis.contrastStudies : '—'}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            IV / oral contrast planned
          </p>
        </div>

        <div className="rounded-xl border border-cyan-200 bg-cyan-50/40 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-cyan-800">
              Orthanc Active
            </span>
            <Database className="h-4 w-4 text-cyan-700" />
          </div>
          <p className="mt-2 text-2xl font-bold text-cyan-900">
            {data ? data.kpis.activePacsStudies : '—'}
          </p>
          <p className="mt-1 text-[11px] text-cyan-700">
            Hot-tier studies (:8042)
          </p>
        </div>

        <div className="rounded-xl border border-violet-200 bg-violet-50/40 p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-violet-800">
              Orthanc Archive
            </span>
            <Archive className="h-4 w-4 text-violet-700" />
          </div>
          <p className="mt-2 text-2xl font-bold text-violet-900">
            {data ? data.kpis.archivePacsStudies : '—'}
          </p>
          <p className="mt-1 text-[11px] text-violet-700">
            Cold-tier studies (:8043)
          </p>
        </div>
      </div>

      {/* AI, Critical Results & HL7 Interface KPI Row */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Link
          href="/reports"
          className="group rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50/70"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-indigo-800">
              AI Provisional Drafts
            </span>
            <Bot className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <p className="text-2xl font-bold text-indigo-950">
              {data ? data.kpis.aiDraftsCount : '—'}
            </p>
            <span className="text-[11px] font-semibold text-indigo-700 group-hover:underline">
              Open RadAssist →
            </span>
          </div>
          <p className="mt-1 text-[11px] text-indigo-700/80">
            PersistAI RadAssist structured drafts saved
          </p>
        </Link>

        <Link
          href="/reports"
          className={`group rounded-xl border p-4 shadow-sm transition ${
            (data?.kpis.criticalResultsCount ?? 0) > 0
              ? 'border-rose-200 bg-rose-50/50 hover:border-rose-300'
              : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-rose-800">
              Critical Results
            </span>
            <ShieldAlert className="h-4 w-4 text-rose-600" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <p className="text-2xl font-bold text-rose-900">
              {data ? data.kpis.criticalResultsCount : '—'}
            </p>
            <span className="text-[11px] font-semibold text-rose-700 group-hover:underline">
              Review &amp; Ack →
            </span>
          </div>
          <p className="mt-1 text-[11px] text-rose-700/80">
            Reports flagged for immediate provider notification
          </p>
        </Link>

        <Link
          href="/hl7"
          className="group rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-sky-300 hover:bg-sky-50/30"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              HL7 v2.5 Interface
            </span>
            <Network className="h-4 w-4 text-sky-600" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <div className="flex items-center gap-2">
              <p className="text-2xl font-bold text-slate-900">
                {data ? data.kpis.hl7TotalCount : '—'}
              </p>
              {data && (
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
                    AA: {Math.max(0, data.kpis.hl7TotalCount - data.kpis.hl7ErrorCount)}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 ring-1 ${
                      data.kpis.hl7ErrorCount > 0
                        ? 'bg-rose-50 text-rose-700 ring-rose-200'
                        : 'bg-slate-100 text-slate-500 ring-slate-200'
                    }`}
                  >
                    AE: {data.kpis.hl7ErrorCount}
                  </span>
                </div>
              )}
            </div>
            <span className="text-[11px] font-semibold text-sky-700 group-hover:underline">
              HL7 Monitor →
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            ADT^A04 · ORM^O01 · SIU^S12 · ORU^R01 feed
          </p>
        </Link>
      </div>

      {/* PACS Health Row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {data ? (
          <>
            <PacsNodeCard server={data.pacsHealth.active} />
            <PacsNodeCard server={data.pacsHealth.archive} />
          </>
        ) : (
          <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
            Checking Orthanc Active (:8042) & Archive (:8043) health…
          </div>
        )}
      </div>

      {/* Breakdown Charts + Status */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Modality Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Orders by Modality
              </h2>
              <p className="text-xs text-slate-500">
                Distribution across CT, MR, US, CR, DX, MG, PT
              </p>
            </div>
            <Activity className="h-4 w-4 text-sky-600" />
          </div>

          <div className="space-y-3">
            {data?.modalityBreakdown.map((item) => {
              const pct = Math.round((item.count / maxModality) * 100);
              return (
                <div key={item.modality} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-bold text-slate-800">
                      {item.modality}
                    </span>
                    <span className="font-semibold text-slate-600">
                      {item.count} orders
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-sky-600 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Facility Breakdown */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Orders by Facility
              </h2>
              <p className="text-xs text-slate-500">
                Hospital campuses & outpatient imaging centers
              </p>
            </div>
            <Building2 className="h-4 w-4 text-indigo-600" />
          </div>

          <div className="space-y-3">
            {data?.facilityBreakdown.map((item) => {
              const pct = Math.round((item.count / maxFacility) * 100);
              return (
                <div key={item.facility_code} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800">
                      <span className="mr-1.5 font-mono text-[11px] text-slate-500">
                        {item.facility_code}
                      </span>
                      {item.facility_name}
                    </span>
                    <span className="font-semibold text-slate-600">
                      {item.count}
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-indigo-600 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Recent Audit & Webhook Activity Feed */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-slate-500" />
            <h2 className="text-sm font-bold text-slate-900">
              Recent Audit & PACS Webhook Activity
            </h2>
          </div>
          <Link
            href="/pacs"
            className="text-xs font-semibold text-sky-700 hover:text-sky-800"
          >
            Open PACS Manager →
          </Link>
        </div>

        <div className="divide-y divide-slate-100">
          {data?.recentAuditLogs.length ? (
            data.recentAuditLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-col justify-between gap-2 px-5 py-3 text-xs sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-800">
                      {log.event_type}
                    </span>
                    {log.accession_number && (
                      <span className="font-mono text-slate-600">
                        ACC: {log.accession_number}
                      </span>
                    )}
                    {(log.source_tier || log.target_tier) && (
                      <span className="rounded bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800">
                        {log.source_tier || '—'} → {log.target_tier || '—'}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-slate-600">
                    {log.details || 'No additional details'}
                  </p>
                </div>
                <div className="shrink-0 text-right text-[11px] text-slate-400">
                  <p className="font-medium text-slate-600">
                    {log.actor_username || 'system'}
                  </p>
                  <p>{formatDateTime(log.created_at)}</p>
                </div>
              </div>
            ))
          ) : (
            <div className="px-5 py-8 text-center text-xs text-slate-400">
              No recent audit events recorded yet.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
