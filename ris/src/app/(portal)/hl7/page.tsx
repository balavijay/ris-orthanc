'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Eye,
  Network,
  RefreshCw,
  RotateCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import { formatDateTime } from '@/components/ClinicalBadges';
import { SortableHeader } from '@/components/SortableHeader';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import {
  toTimestamp,
  useTableSort,
  type SortValue,
} from '@/lib/table-sort';
import type { Hl7Message } from '@/lib/types';

interface Hl7Counts {
  total: number;
  accepted: number;
  errors: number;
}

function MsgTypeBadge({ type }: { type: string }) {
  const palette: Record<string, string> = {
    'ADT^A04': 'bg-indigo-50 text-indigo-800 ring-indigo-200',
    'ORM^O01': 'bg-sky-50 text-sky-800 ring-sky-200',
    'SIU^S12': 'bg-teal-50 text-teal-800 ring-teal-200',
    'ORU^R01': 'bg-purple-50 text-purple-800 ring-purple-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 font-mono text-xs font-bold ring-1 ${
        palette[type] || 'bg-slate-100 text-slate-800 ring-slate-200'
      }`}
    >
      {type}
    </span>
  );
}

function AckStatusBadge({ status }: { status: string }) {
  const isError = status.startsWith('AE');
  if (isError) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200">
        <AlertTriangle className="h-3 w-3 text-rose-600" />
        {status}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
      <CheckCircle2 className="h-3 w-3 text-emerald-600" />
      {status}
    </span>
  );
}

function splitHl7Segments(raw: string): string[] {
  return raw
    .split(/\r\n|\r|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

type Hl7SortKey =
  | 'id'
  | 'timestamp'
  | 'msg_type'
  | 'accession'
  | 'mrn'
  | 'actor'
  | 'ack_status'
  | 'actions';

const HL7_SORT_ACCESSORS: Record<Hl7SortKey, (m: Hl7Message) => SortValue> = {
  id: (m) => m.id,
  timestamp: (m) => toTimestamp(m.created_at) ?? m.id,
  msg_type: (m) => m.msg_type,
  accession: (m) => m.accession_number,
  mrn: (m) => m.mrn,
  actor: (m) => m.actor_username || 'system',
  ack_status: (m) => m.ack_status,
  actions: (m) => (m.ack_status.startsWith('AE') ? 'Resend' : 'View Raw HL7'),
};

const HL7_DESC_FIRST_KEYS: readonly Hl7SortKey[] = ['id', 'timestamp'];

function defaultHl7Comparator(a: Hl7Message, b: Hl7Message): number {
  return b.id - a.id;
}

export default function Hl7Page() {
  const [messages, setMessages] = useState<Hl7Message[]>([]);
  const [counts, setCounts] = useState<Hl7Counts>({
    total: 0,
    accepted: 0,
    errors: 0,
  });
  const [loading, setLoading] = useState<boolean>(true);

  const [msgTypeFilter, setMsgTypeFilter] = useState<string>('ALL');
  const [ackFilter, setAckFilter] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');

  const [selectedMessage, setSelectedMessage] = useState<Hl7Message | null>(null);
  const [resendingId, setResendingId] = useState<number | null>(null);

  const {
    sortedRows: sortedMessages,
    sortKey,
    sortDirection,
    onSort,
  } = useTableSort(messages, {
    accessors: HL7_SORT_ACCESSORS,
    initialKey: 'timestamp',
    initialDirection: 'desc',
    defaultComparator: defaultHl7Comparator,
    descFirstKeys: HL7_DESC_FIRST_KEYS,
  });

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (msgTypeFilter !== 'ALL') qs.set('type', msgTypeFilter);
      if (ackFilter !== 'ALL') qs.set('status', ackFilter);
      if (search.trim()) qs.set('search', search.trim());

      const res = await fetch(`/api/hl7?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        setMessages(json.messages || []);
        setCounts(json.counts || { total: 0, accepted: 0, errors: 0 });
      } else {
        pushToast({
          type: 'error',
          title: 'Failed to load HL7 messages',
          description: json.error || `HTTP ${res.status}`,
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Network error loading HL7 feed',
        description: err instanceof Error ? err.message : 'Unable to reach RIS API',
      });
    } finally {
      setLoading(false);
    }
  }, [msgTypeFilter, ackFilter, search, pushToast]);

  useEffect(() => {
    const t = setTimeout(loadMessages, 150);
    return () => clearTimeout(t);
  }, [loadMessages]);

  async function handleResend(msg: Hl7Message) {
    setResendingId(msg.id);
    try {
      const res = await fetch(`/api/hl7/${msg.id}/resend`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: `Resend failed (#${msg.id})`,
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }

      pushToast({
        type: 'success',
        title: `HL7 ${msg.msg_type} #${msg.id} Resent`,
        description: `ACK updated to ${json.message?.ack_status || 'AA – Accepted'}`,
      });

      if (selectedMessage?.id === msg.id && json.message) {
        setSelectedMessage(json.message as Hl7Message);
      }
      await loadMessages();
    } finally {
      setResendingId(null);
    }
  }

  async function handleCopyRaw(raw: string) {
    try {
      await navigator.clipboard.writeText(splitHl7Segments(raw).join('\n'));
      pushToast({
        type: 'info',
        title: 'Copied raw HL7 payload to clipboard',
      });
    } catch {
      pushToast({
        type: 'error',
        title: 'Clipboard copy unavailable',
      });
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            <Network className="h-6 w-6 text-sky-600" />
            HL7 v2.5 Interface Monitor
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Outbound clinical messaging feed to MPI, PACS, and EMR interfaces
            (ADT^A04, ORM^O01, SIU^S12, ORU^R01)
          </p>
        </div>

        <button
          type="button"
          onClick={loadMessages}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Feed
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Total HL7 Messages
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900">{counts.total}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            Recorded outbound dispatches
          </p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            Accepted (AA)
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-900">
            {counts.accepted}
          </p>
          <p className="mt-0.5 text-xs text-emerald-700">
            Application Accept acknowledged
          </p>
        </div>
        <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
            Errors (AE)
          </p>
          <p className="mt-1 text-2xl font-bold text-rose-900">{counts.errors}</p>
          <p className="mt-0.5 text-xs text-rose-700">
            Require manual resend verification
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search accession number, MRN, or HL7 segment…"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by HL7 message type"
          value={msgTypeFilter}
          onChange={(e) => setMsgTypeFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 focus:border-sky-600 focus:outline-none"
        >
          <option value="ALL">All Message Types</option>
          <option value="ADT^A04">ADT^A04 (Registration)</option>
          <option value="ORM^O01">ORM^O01 (Order / Arrival)</option>
          <option value="SIU^S12">SIU^S12 (Scheduling)</option>
          <option value="ORU^R01">ORU^R01 (Result / Report)</option>
        </select>

        <select
          aria-label="Filter by ACK status"
          value={ackFilter}
          onChange={(e) => setAckFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 focus:border-sky-600 focus:outline-none"
        >
          <option value="ALL">All ACK Statuses</option>
          <option value="AA – Accepted">AA – Accepted</option>
          <option value="AE – Error">AE – Error</option>
        </select>
      </div>

      {/* Message Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 bg-slate-50 px-5 py-3 text-xs font-bold text-slate-700">
          HL7 Message Queue ({messages.length} shown)
        </div>
        {messages.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {loading
              ? 'Loading HL7 messages…'
              : 'No HL7 messages match the current filters.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                <tr>
                  <SortableHeader
                    label="ID"
                    columnKey="id"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Timestamp"
                    columnKey="timestamp"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Message Type"
                    columnKey="msg_type"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Accession"
                    columnKey="accession"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="MRN"
                    columnKey="mrn"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Actor"
                    columnKey="actor"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="ACK Status"
                    columnKey="ack_status"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Actions"
                    columnKey="actions"
                    activeKey={sortKey}
                    direction={sortDirection}
                    onSort={onSort}
                    align="right"
                    className="px-4 py-2.5 text-right"
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedMessages.map((m) => {
                  const isError = m.ack_status.startsWith('AE');
                  return (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-slate-400">
                        #{m.id}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                        {formatDateTime(m.created_at)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <MsgTypeBadge type={m.msg_type} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-slate-900">
                        {m.accession_number || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-700">
                        {m.mrn || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                        {m.actor_username || 'system'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <AckStatusBadge status={m.ack_status} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedMessage(m)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <Eye className="h-3.5 w-3.5 text-sky-600" />
                            View Raw HL7
                          </button>
                          {isError && (
                            <button
                              type="button"
                              disabled={resendingId === m.id}
                              onClick={() => handleResend(m)}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              <RotateCw
                                className={`h-3.5 w-3.5 ${
                                  resendingId === m.id ? 'animate-spin' : ''
                                }`}
                              />
                              {resendingId === m.id ? 'Resending…' : 'Resend'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* View Raw HL7 Modal */}
      {selectedMessage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4">
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <Terminal className="h-4 w-4 text-sky-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Raw HL7 v2.5 Payload — Message #{selectedMessage.id}
                </h3>
                <MsgTypeBadge type={selectedMessage.msg_type} />
                <AckStatusBadge status={selectedMessage.ack_status} />
              </div>
              <button
                type="button"
                onClick={() => setSelectedMessage(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 p-5">
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Accession
                  </p>
                  <p className="mt-0.5 font-mono font-bold text-slate-900">
                    {selectedMessage.accession_number || '—'}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    MRN
                  </p>
                  <p className="mt-0.5 font-mono font-bold text-slate-900">
                    {selectedMessage.mrn || '—'}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Actor
                  </p>
                  <p className="mt-0.5 font-semibold text-slate-900">
                    {selectedMessage.actor_username || 'system'}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Timestamp
                  </p>
                  <p className="mt-0.5 text-slate-700">
                    {formatDateTime(selectedMessage.created_at)}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 shadow-inner">
                {splitHl7Segments(selectedMessage.raw_message).map((seg, idx) => {
                  const pipeIdx = seg.indexOf('|');
                  const segName = pipeIdx > 0 ? seg.slice(0, pipeIdx) : seg.slice(0, 3);
                  const segBody = pipeIdx > 0 ? seg.slice(pipeIdx) : '';
                  return (
                    <div key={idx} className="whitespace-pre-wrap break-all py-0.5">
                      <span className="font-bold text-sky-400">{segName}</span>
                      <span className="text-emerald-300">{segBody}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => handleCopyRaw(selectedMessage.raw_message)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy HL7 Segments
              </button>

              <div className="flex items-center gap-2">
                {selectedMessage.ack_status.startsWith('AE') && (
                  <button
                    type="button"
                    disabled={resendingId === selectedMessage.id}
                    onClick={() => handleResend(selectedMessage)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    <RotateCw
                      className={`h-3.5 w-3.5 ${
                        resendingId === selectedMessage.id ? 'animate-spin' : ''
                      }`}
                    />
                    {resendingId === selectedMessage.id
                      ? 'Resending…'
                      : 'Resend Message'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedMessage(null)}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Close
                </button>
              </div>
            </div>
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
