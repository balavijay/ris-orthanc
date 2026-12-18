'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import {
  AllergyBadge,
  ModalityBadge,
  PriorityBadge,
  formatDateTime,
} from '@/components/ClinicalBadges';
import { SortableHeader } from '@/components/SortableHeader';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import {
  compareSortValues,
  priorityRank,
  toTimestamp,
  useTableSort,
  type SortDirection,
  type SortValue,
} from '@/lib/table-sort';
import type {
  AiScheduleAuditTraceEntry,
  AiScheduleProposal,
  AiScheduleSlotOption,
  RadiologyOrderWithContext,
  ScheduleResponse,
  ScheduleRoom,
  SessionUser,
} from '@/lib/types';

function buildHalfHourSlots(): string[] {
  const slots: string[] = [];
  for (let h = 7; h <= 21; h += 1) {
    const hh = String(h).padStart(2, '0');
    slots.push(`${hh}:00`);
    slots.push(`${hh}:30`);
  }
  return slots;
}

const TIME_SLOTS = buildHalfHourSlots();

function extractTimeHHMM(iso: string | null | undefined): string {
  if (!iso || iso.length < 16) return '';
  return iso.slice(11, 16);
}

function extractDateYYYYMMDD(iso: string | null | undefined): string {
  if (!iso || iso.length < 10) return '';
  return iso.slice(0, 10);
}

function getSlotBucket(iso: string | null | undefined): string {
  const hhmm = extractTimeHHMM(iso);
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return '';
  const hh = hhmm.slice(0, 2);
  const mm = Number(hhmm.slice(3, 5));
  return `${hh}:${mm < 30 ? '00' : '30'}`;
}

function stripFloorSuffix(room: string | null | undefined): string {
  return (room || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function roomMatches(
  targetRoom: ScheduleRoom,
  roomName: string | null | undefined,
  aeTitle: string | null | undefined
): boolean {
  const rTrim = (roomName || '').trim();
  const aeTrim = (aeTitle || '').trim();
  if (rTrim && rTrim === targetRoom.room) return true;
  if (aeTrim && aeTrim === targetRoom.ae_title) return true;
  if (rTrim && stripFloorSuffix(rTrim) === stripFloorSuffix(targetRoom.room)) {
    return true;
  }
  return false;
}

function completenessBadgeClass(status: string | undefined): string {
  const val = (status || '').toLowerCase();
  if (val === 'complete') {
    return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200';
  }
  if (val === 'incomplete') {
    return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200';
  }
  return 'bg-rose-50 text-rose-800 ring-1 ring-rose-200';
}

function readinessBadgeClass(status: string | undefined): string {
  const val = (status || '').toLowerCase();
  if (val === 'ready') {
    return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200';
  }
  if (val === 'at_risk') {
    return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200';
  }
  return 'bg-rose-50 text-rose-800 ring-1 ring-rose-200';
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

function ScheduleStatusBadge({ status }: { status: string | null | undefined }) {
  const val = (status || 'Ordered').trim();
  if (val === 'Scheduled') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700 ring-1 ring-sky-200">
        <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
        Scheduled
      </span>
    );
  }
  if (val === 'Arrived') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-300">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        Arrived
      </span>
    );
  }
  if (val === 'In Progress' || val === 'Completed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        {val}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200">
      {val}
    </span>
  );
}

function getSlotCardClasses(status: string | null | undefined): string {
  const val = (status || '').trim();
  if (val === 'Arrived') {
    return 'border-amber-300 bg-amber-50/95 text-amber-950 hover:border-amber-400 hover:bg-amber-100/80';
  }
  if (val === 'In Progress' || val === 'Completed') {
    return 'border-emerald-300 bg-emerald-50/95 text-emerald-950 hover:border-emerald-400 hover:bg-emerald-100/80';
  }
  return 'border-sky-300 bg-sky-50/95 text-sky-950 hover:border-sky-400 hover:bg-sky-100/80';
}

function isIffaFollowUpOrder(
  order?: {
    source_system?: string | null;
    clinical_indication?: string | null;
  } | null
): boolean {
  if (!order) return false;
  return (
    order.source_system === 'IFFA_FOLLOW_UP' ||
    (order.clinical_indication || '').includes('[Source Case:')
  );
}

type UnscheduledSortKey =
  | 'priority'
  | 'accession'
  | 'patient'
  | 'procedure'
  | 'status'
  | 'ordered'
  | 'action';

const UNSCHEDULED_ACCESSORS: Record<
  UnscheduledSortKey,
  (o: RadiologyOrderWithContext) => SortValue
> = {
  priority: (o) => priorityRank(o.priority),
  accession: (o) => o.accession_number,
  patient: (o) => o.patient_name,
  procedure: (o) => `${o.modality} ${o.requested_procedure_description}`,
  status: (o) => o.order_status,
  ordered: (o) => toTimestamp(o.order_date_time),
  action: (o) => toTimestamp(o.order_date_time),
};

const UNSCHEDULED_DESC_FIRST_KEYS: readonly UnscheduledSortKey[] = [
  'priority',
  'ordered',
  'action',
];

function defaultUnscheduledComparator(
  a: RadiologyOrderWithContext,
  b: RadiologyOrderWithContext
): number {
  return (
    compareSortValues(
      toTimestamp(a.order_date_time),
      toTimestamp(b.order_date_time),
      'desc'
    ) || compareSortValues(a.record_id, b.record_id, 'desc')
  );
}

type ArrivalSortKey =
  | 'time'
  | 'priority'
  | 'accession'
  | 'patient'
  | 'procedure'
  | 'room'
  | 'actions';

const ARRIVAL_ACCESSORS: Record<
  ArrivalSortKey,
  (o: RadiologyOrderWithContext) => SortValue
> = {
  time: (o) => toTimestamp(o.scheduled_date_time),
  priority: (o) => priorityRank(o.priority),
  accession: (o) => o.accession_number,
  patient: (o) => o.patient_name,
  procedure: (o) => `${o.modality} ${o.requested_procedure_description}`,
  room: (o) =>
    `${o.scheduled_location || ''} ${o.scheduled_station_ae_title || ''}`.trim(),
  actions: (o) => o.order_status,
};

const ARRIVAL_DESC_FIRST_KEYS: readonly ArrivalSortKey[] = [
  'time',
  'priority',
];

function defaultArrivalComparator(
  a: RadiologyOrderWithContext,
  b: RadiologyOrderWithContext
): number {
  return (
    compareSortValues(
      toTimestamp(a.scheduled_date_time),
      toTimestamp(b.scheduled_date_time),
      'desc'
    ) || compareSortValues(a.record_id, b.record_id, 'desc')
  );
}

export default function SchedulePage() {
  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const targetProposalIdRef = useRef<number | null>(null);
  const targetRecordIdRef = useRef<string | null>(null);
  const autoOpenedProposalRef = useRef<boolean>(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get('date');
    if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      setSelectedDate(dateParam);
    }
    const propIdParam = params.get('proposalId');
    if (propIdParam && /^\d+$/.test(propIdParam)) {
      targetProposalIdRef.current = Number(propIdParam);
    }
    const recIdParam = params.get('recordId');
    if (recIdParam) {
      targetRecordIdRef.current = recIdParam.trim();
    }
  }, []);
  const [scheduleData, setScheduleData] = useState<ScheduleResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const [showAllRooms, setShowAllRooms] = useState<boolean>(false);

  // Schedule / Reschedule modal state
  const [modalOrder, setModalOrder] = useState<RadiologyOrderWithContext | null>(null);
  const [schedDate, setSchedDate] = useState<string>(todayStr);
  const [schedTime, setSchedTime] = useState<string>('09:00');
  const [schedRoom, setSchedRoom] = useState<string>('');
  const [schedAeTitle, setSchedAeTitle] = useState<string>('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingSchedule, setSubmittingSchedule] = useState<boolean>(false);

  // Inspect modal state
  const [inspectOrder, setInspectOrder] = useState<RadiologyOrderWithContext | null>(null);
  const [arrivingId, setArrivingId] = useState<string | null>(null);

  // Project 4 Order & Access Agent AI scheduling state
  const [proposingAll, setProposingAll] = useState<boolean>(false);
  const [proposingRecordId, setProposingRecordId] = useState<string | null>(null);
  const [reviewProposal, setReviewProposal] = useState<AiScheduleProposal | null>(null);
  const [modifyMode, setModifyMode] = useState<boolean>(false);
  const [modDate, setModDate] = useState<string>(todayStr);
  const [modTime, setModTime] = useState<string>('09:00');
  const [modRoom, setModRoom] = useState<string>('');
  const [modAeTitle, setModAeTitle] = useState<string>('');
  const [decisionNotes, setDecisionNotes] = useState<string>('');
  const [aiModalError, setAiModalError] = useState<string | null>(null);
  const [submittingAiAction, setSubmittingAiAction] = useState<
    'confirm' | 'modify' | 'reject' | null
  >(null);
  const [auditTraceOpen, setAuditTraceOpen] = useState<boolean>(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.user) setCurrentUser(d.user);
      })
      .catch(() => {});
  }, []);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/schedule?date=${encodeURIComponent(selectedDate)}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (res.ok) {
        setScheduleData(json as ScheduleResponse);
      } else {
        pushToast({
          type: 'error',
          title: 'Failed to load schedule',
          description: json.error || `HTTP ${res.status}`,
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Network error loading schedule',
        description: err instanceof Error ? err.message : 'Unable to reach RIS API',
      });
    } finally {
      setLoading(false);
    }
  }, [selectedDate, pushToast]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule]);

  const canSchedule =
    currentUser?.role === 'ADMIN' ||
    currentUser?.role === 'SCHEDULING_COORDINATOR';
  const canArrive =
    currentUser?.role === 'ADMIN' ||
    currentUser?.role === 'SCHEDULING_COORDINATOR';

  const unscheduled = useMemo(
    () => scheduleData?.unscheduled ?? [],
    [scheduleData]
  );
  const dayOrders = useMemo(
    () => scheduleData?.dayOrders ?? [],
    [scheduleData]
  );
  const arrivalQueue = useMemo(
    () => dayOrders.filter((o) => o.order_status === 'Scheduled'),
    [dayOrders]
  );
  const arrivedTodayCount = useMemo(
    () => dayOrders.filter((o) => o.order_status === 'Arrived').length,
    [dayOrders]
  );
  const allRooms = useMemo(
    () => scheduleData?.allRooms ?? [],
    [scheduleData]
  );
  const activeDayRooms = useMemo(
    () => scheduleData?.rooms ?? [],
    [scheduleData]
  );
  const aiProposals = useMemo(
    () =>
      (scheduleData?.aiProposals ?? []).filter(
        (p) => p.status === 'PENDING_CONFIRMATION'
      ),
    [scheduleData]
  );
  const agentHealth = scheduleData?.agentHealth ?? null;

  const pendingProposalByRecordId = useMemo(() => {
    const map = new Map<string, AiScheduleProposal>();
    for (const p of aiProposals) {
      if (!map.has(p.record_id)) {
        map.set(p.record_id, p);
      }
    }
    return map;
  }, [aiProposals]);

  const dayAiProposals = useMemo(
    () => aiProposals.filter((p) => p.proposed_date === selectedDate),
    [aiProposals, selectedDate]
  );

  const mergedAllRooms: ScheduleRoom[] = useMemo(() => {
    const map = new Map<string, ScheduleRoom>();
    for (const r of allRooms) {
      map.set(`${r.room}||${r.ae_title}`, r);
    }
    for (const p of aiProposals) {
      const exists = Array.from(map.values()).some((r) =>
        roomMatches(r, p.proposed_room, p.proposed_ae_title)
      );
      if (!exists && p.proposed_room) {
        map.set(`${p.proposed_room}||${p.proposed_ae_title}`, {
          room: p.proposed_room,
          ae_title: p.proposed_ae_title || '',
          modalities: p.order?.modality ? [p.order.modality] : [],
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.room.localeCompare(b.room));
  }, [allRooms, aiProposals]);

  const gridRooms: ScheduleRoom[] = useMemo(() => {
    if (showAllRooms) return mergedAllRooms;
    const base = [...activeDayRooms];
    for (const p of dayAiProposals) {
      const exists = base.some((r) =>
        roomMatches(r, p.proposed_room, p.proposed_ae_title)
      );
      if (!exists && p.proposed_room) {
        const fromAll = mergedAllRooms.find((r) =>
          roomMatches(r, p.proposed_room, p.proposed_ae_title)
        );
        base.push(
          fromAll || {
            room: p.proposed_room,
            ae_title: p.proposed_ae_title || '',
            modalities: p.order?.modality ? [p.order.modality] : [],
          }
        );
      }
    }
    if (base.length > 0) {
      return base.sort((a, b) => a.room.localeCompare(b.room));
    }
    return mergedAllRooms;
  }, [showAllRooms, mergedAllRooms, activeDayRooms, dayAiProposals]);

  const {
    sortedRows: sortedUnscheduled,
    sortKey: unscheduledSortKey,
    sortDirection: unscheduledSortDir,
    onSort: onSortUnscheduled,
  } = useTableSort(unscheduled, {
    accessors: UNSCHEDULED_ACCESSORS,
    initialKey: 'ordered',
    initialDirection: 'desc',
    defaultComparator: defaultUnscheduledComparator,
    descFirstKeys: UNSCHEDULED_DESC_FIRST_KEYS,
  });

  const {
    sortedRows: sortedArrivalQueue,
    sortKey: arrivalSortKey,
    sortDirection: arrivalSortDir,
    onSort: onSortArrival,
  } = useTableSort(arrivalQueue, {
    accessors: ARRIVAL_ACCESSORS,
    initialKey: 'time',
    initialDirection: 'desc',
    defaultComparator: defaultArrivalComparator,
    descFirstKeys: ARRIVAL_DESC_FIRST_KEYS,
  });

  const [gridSortKey, setGridSortKey] = useState<string>('time');
  const [gridSortDir, setGridSortDir] = useState<SortDirection>('desc');

  const effectiveGridSortKey = useMemo(() => {
    if (gridSortKey === 'time') return 'time';
    const exists = gridRooms.some(
      (r) => `room:${r.room}||${r.ae_title}` === gridSortKey
    );
    return exists ? gridSortKey : 'time';
  }, [gridSortKey, gridRooms]);

  const handleGridSort = useCallback(
    (key: string) => {
      if (effectiveGridSortKey === key) {
        setGridSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      } else {
        setGridSortKey(key);
        setGridSortDir(key === 'time' ? 'desc' : 'asc');
      }
    },
    [effectiveGridSortKey]
  );

  const sortedTimeSlots = useMemo(() => {
    if (effectiveGridSortKey === 'time') {
      const slots = [...TIME_SLOTS];
      return gridSortDir === 'desc' ? slots.reverse() : slots;
    }
    const roomKey = effectiveGridSortKey.slice('room:'.length);
    const targetRoom = gridRooms.find(
      (r) => `${r.room}||${r.ae_title}` === roomKey
    );
    if (!targetRoom) {
      return [...TIME_SLOTS].reverse();
    }
    const getSlotPatient = (slot: string): string | null => {
      const matches = dayOrders
        .filter((o) => {
          if (getSlotBucket(o.scheduled_date_time) !== slot) return false;
          const roomMatch =
            (o.scheduled_location || '').trim() === targetRoom.room;
          const aeMatch =
            (o.scheduled_station_ae_title || '').trim() === targetRoom.ae_title;
          return roomMatch || aeMatch;
        })
        .sort((a, b) =>
          compareSortValues(
            toTimestamp(a.scheduled_date_time),
            toTimestamp(b.scheduled_date_time),
            'desc'
          )
        );
      if (matches[0]?.patient_name) return matches[0].patient_name;
      const proposalMatch = dayAiProposals.find(
        (p) =>
          getSlotBucket(`${p.proposed_date}T${p.proposed_time}:00`) === slot &&
          roomMatches(targetRoom, p.proposed_room, p.proposed_ae_title)
      );
      return proposalMatch?.order?.patient_name ?? proposalMatch?.accession_number ?? null;
    };
    return [...TIME_SLOTS].sort((slotA, slotB) => {
      const cmp = compareSortValues(
        getSlotPatient(slotA),
        getSlotPatient(slotB),
        gridSortDir
      );
      if (cmp !== 0) return cmp;
      return compareSortValues(slotA, slotB, 'desc');
    });
  }, [effectiveGridSortKey, gridSortDir, gridRooms, dayOrders, dayAiProposals]);

  function openScheduleModal(order: RadiologyOrderWithContext) {
    const existingDate = extractDateYYYYMMDD(order.scheduled_date_time);
    const existingTime = extractTimeHHMM(order.scheduled_date_time);
    const matchingModRoom =
      allRooms.find((r) => r.modalities.includes(order.modality)) || allRooms[0];
    const defaultRoom =
      order.scheduled_location || matchingModRoom?.room || `${order.modality} Suite 1`;
    const matchedRoomObj = allRooms.find((r) => r.room === defaultRoom);
    const defaultAe =
      order.scheduled_station_ae_title ||
      matchedRoomObj?.ae_title ||
      `DAL_${order.modality}_01`;

    setModalOrder(order);
    setSchedDate(existingDate || selectedDate || todayStr);
    setSchedTime(existingTime || '09:00');
    setSchedRoom(defaultRoom);
    setSchedAeTitle(defaultAe);
    setModalError(null);
  }

  function handleRoomSelectChange(roomName: string) {
    setSchedRoom(roomName);
    const matched = allRooms.find((r) => r.room === roomName);
    if (matched) {
      setSchedAeTitle(matched.ae_title);
    }
  }

  async function handleSubmitSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!modalOrder) return;
    setModalError(null);
    setSubmittingSchedule(true);

    try {
      const res = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: modalOrder.record_id,
          date: schedDate,
          time: schedTime,
          room: schedRoom.trim(),
          ae_title: schedAeTitle.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const msg = json.error || `HTTP ${res.status}`;
        setModalError(msg);
        pushToast({
          type: 'error',
          title:
            res.status === 409
              ? 'Scheduling Slot Conflict (409)'
              : 'Scheduling Failed',
          description: msg,
        });
        return;
      }

      const mwlDetail = json.mwlSync?.synced
        ? `MWL .wl pushed (${json.mwlSync.message || 'Active PACS'})`
        : `MWL offline (${json.mwlSync?.message || 'saved locally'})`;
      const hl7Detail = json.hl7?.msg_type
        ? `HL7 ${json.hl7.msg_type} #${json.hl7.id} emitted`
        : 'HL7 SIU^S12 emitted';

      pushToast({
        type: 'success',
        title: `Scheduled ${modalOrder.accession_number} — ${schedDate} ${schedTime}`,
        description: `${schedRoom} (${schedAeTitle}) · ${hl7Detail} · ${mwlDetail}`,
      });

      setModalOrder(null);
      setInspectOrder(null);
      if (schedDate !== selectedDate) {
        setSelectedDate(schedDate);
      } else {
        await loadSchedule();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      setModalError(msg);
      pushToast({
        type: 'error',
        title: 'Scheduling request failed',
        description: msg,
      });
    } finally {
      setSubmittingSchedule(false);
    }
  }

  async function handleMarkArrived(order: RadiologyOrderWithContext) {
    setArrivingId(order.record_id);
    try {
      const res = await fetch('/api/schedule', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          record_id: order.record_id,
          action: 'ARRIVE',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        pushToast({
          type: 'error',
          title: 'Arrival check-in failed',
          description: json.error || `HTTP ${res.status}`,
        });
        return;
      }

      pushToast({
        type: 'success',
        title: `Patient Arrived — ${order.patient_name}`,
        description: `${order.accession_number} checked in (${order.scheduled_location || 'Imaging'}). HL7 ORM^O01 emitted.`,
      });
      setInspectOrder(null);
      await loadSchedule();
    } finally {
      setArrivingId(null);
    }
  }

  const roomOptions = useMemo(() => {
    const names = new Set(allRooms.map((r) => r.room));
    if (schedRoom && !names.has(schedRoom)) {
      return [
        { room: schedRoom, ae_title: schedAeTitle || '', modalities: [] },
        ...allRooms,
      ];
    }
    return allRooms;
  }, [allRooms, schedRoom, schedAeTitle]);

  const timeOptions = useMemo(() => {
    if (schedTime && !TIME_SLOTS.includes(schedTime)) {
      return [schedTime, ...TIME_SLOTS].sort();
    }
    return TIME_SLOTS;
  }, [schedTime]);

  const aiModRoomOptions = useMemo(() => {
    const list = [...mergedAllRooms];
    const extras: Array<{ room: string; ae_title: string }> = [];
    if (reviewProposal) {
      extras.push({
        room: reviewProposal.proposed_room,
        ae_title: reviewProposal.proposed_ae_title,
      });
      for (const alt of reviewProposal.payload?.alternative_slots ?? []) {
        extras.push({ room: alt.room, ae_title: alt.ae_title });
      }
    }
    if (modRoom) {
      extras.push({ room: modRoom, ae_title: modAeTitle });
    }
    for (const ex of extras) {
      if (
        ex.room &&
        !list.some((r) => roomMatches(r, ex.room, ex.ae_title))
      ) {
        list.push({
          room: ex.room,
          ae_title: ex.ae_title || '',
          modalities: [],
        });
      }
    }
    return list.sort((a, b) => a.room.localeCompare(b.room));
  }, [mergedAllRooms, reviewProposal, modRoom, modAeTitle]);

  const aiModTimeOptions = useMemo(() => {
    if (modTime && !TIME_SLOTS.includes(modTime)) {
      return [modTime, ...TIME_SLOTS].sort();
    }
    return TIME_SLOTS;
  }, [modTime]);

  const openAiReviewModal = useCallback(
    (proposal: AiScheduleProposal) => {
      setReviewProposal(proposal);
      setModifyMode(false);
      setModDate(proposal.proposed_date || selectedDate || todayStr);
      setModTime((proposal.proposed_time || '09:00').slice(0, 5));
      setModRoom(proposal.proposed_room || '');
      setModAeTitle(proposal.proposed_ae_title || '');
      setDecisionNotes('');
      setAiModalError(null);
      setAuditTraceOpen(false);
    },
    [selectedDate, todayStr]
  );

  useEffect(() => {
    if (autoOpenedProposalRef.current || aiProposals.length === 0) return;
    const pid = targetProposalIdRef.current;
    const rid = targetRecordIdRef.current;
    if (pid === null && !rid) return;

    const matched = aiProposals.find(
      (p) =>
        (pid !== null && p.id === pid) ||
        (rid !== null && p.record_id === rid)
    );
    if (matched) {
      autoOpenedProposalRef.current = true;
      if (matched.proposed_date && matched.proposed_date !== selectedDate) {
        setSelectedDate(matched.proposed_date);
      }
      openAiReviewModal(matched);
    }
  }, [aiProposals, openAiReviewModal, selectedDate]);

  function selectAlternativeSlot(alt: AiScheduleSlotOption) {
    setModDate(alt.date);
    setModTime(alt.time.slice(0, 5));
    setModRoom(alt.room);
    setModAeTitle(alt.ae_title);
    setModifyMode(true);
    setAiModalError(null);
  }

  function handleModRoomChange(roomName: string) {
    setModRoom(roomName);
    const matched = aiModRoomOptions.find((r) => r.room === roomName);
    if (matched?.ae_title) {
      setModAeTitle(matched.ae_title);
    }
  }

  async function handleAiPropose(recordId?: string) {
    if (!canSchedule) return;
    if (recordId) {
      setProposingRecordId(recordId);
    } else {
      setProposingAll(true);
    }

    try {
      const res = await fetch('/api/schedule/ai-propose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(recordId ? { record_id: recordId } : {}),
          date: selectedDate,
        }),
      });
      const json = await res.json();

      if (!res.ok) {
        pushToast({
          type: 'error',
          title: json.offline
            ? 'Order & Access Agent Offline (:8090)'
            : 'AI Scheduling Failed',
          description: json.error || `HTTP ${res.status}`,
        });
        await loadSchedule();
        return;
      }

      const createdCount = Array.isArray(json.proposals)
        ? json.proposals.length
        : 0;
      if (createdCount === 0) {
        pushToast({
          type: 'info',
          title: 'No New AI Proposals Generated',
          description:
            json.message ||
            'All unscheduled orders already have pending AI proposals.',
        });
      } else {
        const first = json.proposals[0] as AiScheduleProposal;
        pushToast({
          type: 'success',
          title: recordId
            ? `AI Suggested Slot — ${first.accession_number}`
            : `Auto AI Schedule Proposed ${createdCount} Slot${createdCount === 1 ? '' : 's'}`,
          description:
            createdCount === 1
              ? `${first.proposed_date} ${first.proposed_time} · ${first.proposed_room} (${first.confidence_score}% confidence). Pending coordinator confirmation.`
              : `Review purple AI cards on the schedule grid or Pending Confirmation queue.`,
        });
        if (
          createdCount === 1 &&
          first.proposed_date &&
          first.proposed_date !== selectedDate
        ) {
          setSelectedDate(first.proposed_date);
          return;
        }
      }
      await loadSchedule();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'AI Schedule Request Failed',
        description:
          err instanceof Error ? err.message : 'Unable to reach /api/schedule/ai-propose',
      });
    } finally {
      setProposingAll(false);
      setProposingRecordId(null);
    }
  }

  async function handleAiDecision(action: 'confirm' | 'modify' | 'reject') {
    if (!reviewProposal || !canSchedule) return;
    setAiModalError(null);
    setSubmittingAiAction(action);

    try {
      const payload: Record<string, unknown> = {
        proposal_id: reviewProposal.id,
        action,
        notes: decisionNotes.trim() || undefined,
      };
      if (action === 'modify') {
        payload.date = modDate;
        payload.time = modTime;
        payload.room = modRoom.trim();
        payload.ae_title = modAeTitle.trim() || undefined;
      }

      const res = await fetch('/api/schedule/ai-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();

      if (!res.ok) {
        const msg = json.error || `HTTP ${res.status}`;
        setAiModalError(msg);
        pushToast({
          type: 'error',
          title:
            res.status === 409
              ? 'Scheduling Slot Conflict (409)'
              : 'AI Decision Failed',
          description: msg,
        });
        return;
      }

      if (action === 'reject') {
        pushToast({
          type: 'info',
          title: `AI Proposal Rejected — ${reviewProposal.accession_number}`,
          description: `Order remains in Unscheduled Queue for manual or re-proposed scheduling.`,
        });
        setReviewProposal(null);
        await loadSchedule();
        return;
      }

      const confirmedProp = json.proposal as AiScheduleProposal | undefined;
      const finalDate =
        confirmedProp?.proposed_date ||
        (action === 'modify' ? modDate : reviewProposal.proposed_date);
      const finalTime =
        confirmedProp?.proposed_time ||
        (action === 'modify' ? modTime : reviewProposal.proposed_time);
      const finalRoom =
        confirmedProp?.proposed_room ||
        (action === 'modify' ? modRoom : reviewProposal.proposed_room);

      const mwlDetail = json.mwlSync?.synced
        ? `MWL .wl pushed (${json.mwlSync.message || 'Active PACS'})`
        : `MWL offline (${json.mwlSync?.message || 'saved locally'})`;
      const hl7Detail = json.hl7?.msg_type
        ? `HL7 ${json.hl7.msg_type} #${json.hl7.id} emitted`
        : 'HL7 SIU^S12 emitted';

      pushToast({
        type: 'success',
        title: `${action === 'modify' ? 'Modified & Confirmed' : 'Confirmed'} ${reviewProposal.accession_number} — ${finalDate} ${finalTime}`,
        description: `${finalRoom} · ${hl7Detail} · ${mwlDetail}`,
      });

      setReviewProposal(null);
      if (finalDate !== selectedDate) {
        setSelectedDate(finalDate);
      } else {
        await loadSchedule();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Request failed';
      setAiModalError(msg);
      pushToast({
        type: 'error',
        title: 'AI Confirmation Failed',
        description: msg,
      });
    } finally {
      setSubmittingAiAction(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & Date Navigation */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            <CalendarClock className="h-6 w-6 text-sky-600" />
            Scheduling & Patient Arrival Desk
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Book imaging appointments with 30-minute modality room conflict
            detection, DICOM MWL sync, HL7 SIU^S12/ORM^O01 dispatch, and front-desk
            arrival check-in
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            title={
              agentHealth?.online
                ? `Project 4 LangGraph Order & Access Agent (${agentHealth.url}) · LLM: ${agentHealth.llm_mode || 'rules_fallback'} (${agentHealth.llm_model || 'gpt-5'}) · Checkpointer: ${agentHealth.checkpointer || 'sqlite'} · Resources: ${agentHealth.resource_count ?? '—'}`
                : agentHealth?.error || 'Project 4 Order & Access Agent (:8090) is offline'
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
              : 'Agent Offline (:8090)'}
          </span>

          <button
            type="button"
            disabled={!canSchedule || proposingAll || unscheduled.length === 0}
            onClick={() => handleAiPropose()}
            title={
              !canSchedule
                ? 'Only ADMIN or Scheduling Coordinator can run Auto AI Schedule'
                : unscheduled.length === 0
                  ? 'No unscheduled orders in queue'
                  : 'Run Project 4 3-Agent LangGraph scheduler on unscheduled orders'
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:bg-purple-200 disabled:text-purple-500"
          >
            <Sparkles className={`h-3.5 w-3.5 ${proposingAll ? 'animate-spin' : ''}`} />
            {proposingAll ? 'AI Scheduling…' : 'Auto AI Schedule'}
          </button>

          <button
            type="button"
            onClick={loadSchedule}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Date Picker & Quick-Jump Active Dates */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
        <div className="flex items-center gap-2">
          <Calendar className="h-4 w-4 text-sky-600" />
          <label
            htmlFor="schedule-date-picker"
            className="text-xs font-bold text-slate-700"
          >
            Schedule Date:
          </label>
          <input
            id="schedule-date-picker"
            type="date"
            value={selectedDate}
            onChange={(e) => {
              if (e.target.value) setSelectedDate(e.target.value);
            }}
            className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="h-5 w-px bg-slate-200 hidden sm:block" />

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mr-1">
            Quick Jump:
          </span>
          <button
            type="button"
            onClick={() => setSelectedDate(todayStr)}
            className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
              selectedDate === todayStr
                ? 'bg-sky-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Today ({todayStr})
          </button>
          {(scheduleData?.availableDates ?? []).map((d) => (
            <button
              key={d.date}
              type="button"
              onClick={() => setSelectedDate(d.date)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                selectedDate === d.date
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <span>{d.date}</span>
              <span
                className={`rounded px-1 text-[10px] font-mono ${
                  selectedDate === d.date
                    ? 'bg-sky-500/50 text-white'
                    : 'bg-white text-slate-600'
                }`}
              >
                {d.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Unscheduled Queue
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {unscheduled.length}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Awaiting slot assignment
          </p>
        </div>
        <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
            Scheduled ({selectedDate})
          </p>
          <p className="mt-1 text-2xl font-bold text-sky-900">
            {arrivalQueue.length}
          </p>
          <p className="mt-0.5 text-[11px] text-sky-700">
            Pending arrival check-in
          </p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
            Arrived Today
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-900">
            {arrivedTodayCount}
          </p>
          <p className="mt-0.5 text-[11px] text-amber-800">
            Ready on Tech Worklist
          </p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
            Total Day Bookings
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-900">
            {dayOrders.length}
          </p>
          <p className="mt-0.5 text-[11px] text-emerald-800">
            Across {activeDayRooms.length} active room{activeDayRooms.length === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {/* AI Scheduling Proposals Pending Coordinator Confirmation */}
      {aiProposals.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-purple-300 bg-purple-50/60 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-200 bg-purple-100/70 px-5 py-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-purple-700" />
              <h2 className="text-sm font-bold text-purple-950">
                AI Scheduling Proposals Pending Coordinator Confirmation ({aiProposals.length})
              </h2>
            </div>
            <span className="rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-semibold text-purple-800 ring-1 ring-purple-200">
              LangGraph Human-in-the-Loop · Confirm, Modify, or Reject
            </span>
          </div>
          <div className="divide-y divide-purple-200/70">
            {aiProposals.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs hover:bg-purple-100/40"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-purple-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      AI · {p.confidence_score}%
                    </span>
                    {isIffaFollowUpOrder(p.order) && (
                      <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-bold text-teal-800 ring-1 ring-teal-300">
                        IFFA Follow-Up
                      </span>
                    )}
                    <span className="font-mono font-bold text-purple-950">
                      {p.accession_number}
                    </span>
                    <span className="font-semibold text-slate-900">
                      {p.order?.patient_name || p.record_id}
                    </span>
                    {p.order && (
                      <>
                        <ModalityBadge modality={p.order.modality} />
                        <span className="text-slate-700">
                          {p.order.requested_procedure_description}
                        </span>
                        <PriorityBadge priority={p.order.priority} />
                      </>
                    )}
                  </div>
                  <p className="text-[11px] text-purple-900">
                    Proposed:{' '}
                    <span className="font-mono font-semibold">
                      {p.proposed_date} {p.proposed_time}
                    </span>{' '}
                    · <span className="font-semibold">{p.proposed_room}</span>{' '}
                    <span className="font-mono text-purple-700">
                      ({p.proposed_ae_title})
                    </span>
                    {p.completeness_status && (
                      <span className="ml-2 text-purple-800">
                        · Completeness: {p.completeness_status}
                      </span>
                    )}
                    {p.readiness_status && (
                      <span className="ml-2 text-purple-800">
                        · Prep: {p.readiness_status}
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {p.proposed_date !== selectedDate && (
                    <button
                      type="button"
                      onClick={() => setSelectedDate(p.proposed_date)}
                      className="rounded-lg border border-purple-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-purple-800 hover:bg-purple-50"
                    >
                      View {p.proposed_date}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openAiReviewModal(p)}
                    className="inline-flex items-center gap-1 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-purple-700"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Review AI Slot
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Section 1: Unscheduled Orders Queue */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Unscheduled Orders Queue ({unscheduled.length})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canSchedule || proposingAll || unscheduled.length === 0}
              onClick={() => handleAiPropose()}
              title={
                !canSchedule
                  ? 'Only ADMIN or Scheduling Coordinator can run Auto AI Schedule'
                  : unscheduled.length === 0
                    ? 'No unscheduled orders in queue'
                    : 'Auto-propose AI slots for unscheduled orders'
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:bg-purple-200 disabled:text-purple-500"
            >
              <Sparkles className={`h-3.5 w-3.5 ${proposingAll ? 'animate-spin' : ''}`} />
              {proposingAll ? 'Proposing…' : 'Auto AI Schedule'}
            </button>
            {!canSchedule && (
              <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                Read-only ({currentUser?.role || 'Staff'}) — ADMIN or Scheduling Coordinator required to schedule
              </span>
            )}
          </div>
        </div>
        {unscheduled.length === 0 ? (
          <div className="px-5 py-6 text-center text-xs text-slate-500">
            All active radiology orders currently have scheduled appointments.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                <tr>
                  <SortableHeader
                    label="Priority"
                    columnKey="priority"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Accession"
                    columnKey="accession"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Patient"
                    columnKey="patient"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Procedure & Modality"
                    columnKey="procedure"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Status"
                    columnKey="status"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Ordered"
                    columnKey="ordered"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Action"
                    columnKey="action"
                    activeKey={unscheduledSortKey}
                    direction={unscheduledSortDir}
                    onSort={onSortUnscheduled}
                    align="right"
                    className="px-4 py-2.5 text-right"
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedUnscheduled.map((o) => {
                  const aiProp = pendingProposalByRecordId.get(o.record_id);
                  return (
                    <tr key={o.record_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <PriorityBadge priority={o.priority} />
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-slate-900">
                        {o.accession_number}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{o.patient_name}</p>
                        <p className="font-mono text-[11px] text-slate-500">{o.mrn}</p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <ModalityBadge modality={o.modality} />
                          <span className="font-medium text-slate-800">
                            {o.requested_procedure_description}
                          </span>
                          {isIffaFollowUpOrder(o) && (
                            <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-bold text-teal-800 ring-1 ring-teal-300">
                              IFFA Follow-Up
                            </span>
                          )}
                        </div>
                        {o.clinical_indication && (
                          <p className="mt-0.5 max-w-xs truncate text-[11px] text-slate-500">
                            {o.clinical_indication}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <ScheduleStatusBadge status={o.order_status} />
                          {aiProp && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-dashed border-purple-400 bg-purple-50 px-2 py-0.5 text-[10px] font-semibold text-purple-900">
                              <Sparkles className="h-3 w-3 text-purple-600" />
                              AI Proposed · {aiProp.proposed_date} {aiProp.proposed_time} ·{' '}
                              {aiProp.proposed_room}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {formatDateTime(o.order_date_time)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {aiProp && (
                            <button
                              type="button"
                              onClick={() => openAiReviewModal(aiProp)}
                              className="inline-flex items-center gap-1 rounded-lg bg-purple-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-purple-700"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              Review AI Slot
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={!canSchedule || proposingRecordId === o.record_id}
                            onClick={() => handleAiPropose(o.record_id)}
                            title={
                              canSchedule
                                ? 'Generate or refresh Project 4 AI slot proposal'
                                : 'Only ADMIN or Scheduling Coordinator can request AI schedule suggestions'
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-purple-300 bg-purple-50 px-2.5 py-1.5 text-xs font-semibold text-purple-800 transition hover:bg-purple-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            <Sparkles
                              className={`h-3.5 w-3.5 ${
                                proposingRecordId === o.record_id ? 'animate-spin' : ''
                              }`}
                            />
                            {proposingRecordId === o.record_id ? 'Suggesting…' : 'AI Suggest'}
                          </button>
                          <button
                            type="button"
                            disabled={!canSchedule}
                            onClick={() => openScheduleModal(o)}
                            title={
                              canSchedule
                                ? 'Assign date, time slot, and modality room'
                                : 'Only ADMIN or Scheduling Coordinator can schedule appointments'
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                          >
                            <CalendarClock className="h-3.5 w-3.5" />
                            Schedule
                          </button>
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

      {/* Section 2: Daily Arrival Desk */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-amber-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Daily Arrival Desk — {selectedDate} ({arrivalQueue.length} Scheduled)
            </h2>
          </div>
          {!canArrive && (
            <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
              Arrival check-in enabled for ADMIN &amp; Scheduling Coordinator
            </span>
          )}
        </div>

        {arrivalQueue.length === 0 ? (
          <div className="px-5 py-6 text-center text-xs text-slate-500">
            No patients currently awaiting check-in in Scheduled status for{' '}
            <span className="font-mono font-semibold">{selectedDate}</span>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase text-slate-500">
                <tr>
                  <SortableHeader
                    label="Time"
                    columnKey="time"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Priority"
                    columnKey="priority"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Accession"
                    columnKey="accession"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Patient"
                    columnKey="patient"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Procedure"
                    columnKey="procedure"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Room / AE Title"
                    columnKey="room"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    className="px-4 py-2.5"
                  />
                  <SortableHeader
                    label="Actions"
                    columnKey="actions"
                    activeKey={arrivalSortKey}
                    direction={arrivalSortDir}
                    onSort={onSortArrival}
                    align="right"
                    className="px-4 py-2.5 text-right"
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedArrivalQueue.map((o) => (
                  <tr key={o.record_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-bold text-slate-900">
                      {extractTimeHHMM(o.scheduled_date_time) || '—'}
                    </td>
                    <td className="px-4 py-3">
                      <PriorityBadge priority={o.priority} />
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-800">
                      {o.accession_number}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{o.patient_name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] text-slate-500">
                          {o.mrn}
                        </span>
                        <AllergyBadge
                          allergy={o.allergy_status}
                          contrastReaction={o.contrast_reaction_history}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <ModalityBadge modality={o.modality} />
                        <span className="font-medium text-slate-800">
                          {o.requested_procedure_description}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">
                        {o.scheduled_location || '—'}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {o.scheduled_station_ae_title || '—'}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!canArrive || arrivingId === o.record_id}
                          onClick={() => handleMarkArrived(o)}
                          title={
                            canArrive
                              ? 'Mark patient as arrived and dispatch ORM^O01'
                              : 'Only ADMIN or Scheduling Coordinator can mark arrived'
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {arrivingId === o.record_id ? 'Checking in…' : 'Mark Arrived'}
                        </button>
                        <button
                          type="button"
                          disabled={!canSchedule}
                          onClick={() => openScheduleModal(o)}
                          title={
                            canSchedule
                              ? 'Reschedule date, time, or room'
                              : 'Only ADMIN or Scheduling Coordinator can reschedule'
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Reschedule
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section 3: Visual 30-Minute Room Schedule Grid */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-5 py-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <MapPin className="h-4 w-4 text-sky-600" />
              30-Minute Room Schedule Grid — {selectedDate}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Click any appointment card to inspect details, mark arrived, or reschedule
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded border border-dashed border-purple-400 bg-purple-50 px-2 py-0.5 font-semibold text-purple-950">
                AI Scheduled (Pending Confirmation)
              </span>
              <span className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-0.5 font-semibold text-sky-900">
                Scheduled
              </span>
              <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-semibold text-amber-900">
                Arrived
              </span>
              <span className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-900">
                In Progress / Completed
              </span>
            </div>

            {mergedAllRooms.length > activeDayRooms.length && activeDayRooms.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllRooms((v) => !v)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
              >
                {showAllRooms
                  ? `Active Rooms Only (${activeDayRooms.length})`
                  : `Show All Rooms (${mergedAllRooms.length})`}
              </button>
            )}
          </div>
        </div>

        {gridRooms.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No modality rooms configured for this date.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-slate-100/80 text-[11px] font-bold text-slate-700">
                  <SortableHeader
                    label="Time"
                    columnKey="time"
                    activeKey={effectiveGridSortKey}
                    direction={gridSortDir}
                    onSort={handleGridSort}
                    className="sticky left-0 z-10 w-20 border-b border-r border-slate-200 bg-slate-100 px-3 py-2.5 font-mono"
                  />
                  {gridRooms.map((r) => (
                    <SortableHeader
                      key={`${r.room}-${r.ae_title}`}
                      columnKey={`room:${r.room}||${r.ae_title}`}
                      activeKey={effectiveGridSortKey}
                      direction={gridSortDir}
                      onSort={handleGridSort}
                      className="min-w-[190px] border-b border-r border-slate-200 px-3 py-2 align-top"
                      label={
                        <div className="text-left normal-case">
                          <div className="font-bold text-slate-900">{r.room}</div>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] font-normal text-slate-500">
                            <span>{r.ae_title}</span>
                            {r.modalities.length > 0 && (
                              <span className="rounded bg-white px-1 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200">
                                {r.modalities.join(', ')}
                              </span>
                            )}
                          </div>
                        </div>
                      }
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedTimeSlots.map((slot) => (
                  <tr key={slot} className="hover:bg-slate-50/50">
                    <td className="sticky left-0 z-10 border-b border-r border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] font-semibold text-slate-600">
                      {slot}
                    </td>
                    {gridRooms.map((r) => {
                      const matches = dayOrders
                        .filter((o) => {
                          if (getSlotBucket(o.scheduled_date_time) !== slot) return false;
                          return roomMatches(
                            r,
                            o.scheduled_location,
                            o.scheduled_station_ae_title
                          );
                        })
                        .sort((a, b) =>
                          compareSortValues(
                            toTimestamp(a.scheduled_date_time),
                            toTimestamp(b.scheduled_date_time),
                            'desc'
                          )
                        );
                      const proposalMatches = dayAiProposals.filter(
                        (p) =>
                          getSlotBucket(`${p.proposed_date}T${p.proposed_time}:00`) ===
                            slot &&
                          roomMatches(r, p.proposed_room, p.proposed_ae_title)
                      );
                      return (
                        <td
                          key={`${slot}-${r.room}-${r.ae_title}`}
                          className="border-b border-r border-slate-200 p-1.5 align-top"
                        >
                          {matches.length === 0 && proposalMatches.length === 0 ? (
                            <div className="h-6" />
                          ) : (
                            <div className="space-y-1">
                              {proposalMatches.map((p) => (
                                <button
                                  key={`ai-prop-${p.id}`}
                                  type="button"
                                  onClick={() => openAiReviewModal(p)}
                                  className="w-full rounded-lg border border-dashed border-purple-400 bg-purple-50 p-2 text-left text-purple-950 transition hover:border-purple-500 hover:bg-purple-100/80"
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate font-bold">
                                      {p.order?.patient_name || p.accession_number}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] font-semibold opacity-80">
                                      {p.proposed_time}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 truncate text-[11px] opacity-90">
                                    {p.order?.requested_procedure_description ||
                                      'Imaging Exam'}
                                  </div>
                                  <div className="mt-1 flex items-center justify-between gap-1">
                                    <span className="font-mono text-[10px] opacity-80">
                                      {p.accession_number}
                                    </span>
                                    <div className="flex items-center gap-1">
                                      {isIffaFollowUpOrder(p.order) && (
                                        <span className="rounded bg-teal-50 px-1 py-0.5 text-[9px] font-bold text-teal-800 ring-1 ring-teal-300">
                                          IFFA Follow-Up
                                        </span>
                                      )}
                                      <span className="inline-flex items-center gap-1 rounded bg-purple-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                        <Sparkles className="h-2.5 w-2.5" />
                                        AI · Confirm
                                      </span>
                                    </div>
                                  </div>
                                </button>
                              ))}
                              {matches.map((o) => (
                                <button
                                  key={o.record_id}
                                  type="button"
                                  onClick={() => setInspectOrder(o)}
                                  className={`w-full rounded-lg border p-2 text-left transition ${getSlotCardClasses(
                                    o.order_status
                                  )}`}
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate font-bold">
                                      {o.patient_name}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] font-semibold opacity-80">
                                      {extractTimeHHMM(o.scheduled_date_time)}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 truncate text-[11px] opacity-90">
                                    {o.requested_procedure_description}
                                  </div>
                                  <div className="mt-1 flex items-center justify-between gap-1">
                                    <span className="font-mono text-[10px] opacity-80">
                                      {o.accession_number}
                                    </span>
                                    <ScheduleStatusBadge status={o.order_status} />
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Inspect Appointment Modal */}
      {inspectOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                  <Eye className="h-4 w-4 text-sky-600" />
                  Appointment Details — {inspectOrder.accession_number}
                </h3>
                <p className="text-xs text-slate-500">
                  Record {inspectOrder.record_id} · {inspectOrder.mrn}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 p-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {inspectOrder.patient_name}
                  </p>
                  <p className="font-mono text-[11px] text-slate-500">
                    MRN: {inspectOrder.mrn} · Sex: {inspectOrder.administrative_sex || '—'} ·
                    DOB: {inspectOrder.date_of_birth || '—'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <PriorityBadge priority={inspectOrder.priority} />
                  <ScheduleStatusBadge status={inspectOrder.order_status} />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-200 p-3">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Procedure
                  </p>
                  <p className="mt-1 font-semibold text-slate-900">
                    {inspectOrder.requested_procedure_description}
                  </p>
                  <div className="mt-1">
                    <ModalityBadge modality={inspectOrder.modality} />
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-3">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Room & Station
                  </p>
                  <p className="mt-1 font-semibold text-slate-900">
                    {inspectOrder.scheduled_location || '—'}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    AE: {inspectOrder.scheduled_station_ae_title || '—'}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 p-3">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Scheduled Slot
                  </p>
                  <p className="mt-1 font-semibold text-slate-900">
                    {formatDateTime(inspectOrder.scheduled_date_time)}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 p-3">
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Arrived Time
                  </p>
                  <p className="mt-1 font-semibold text-slate-900">
                    {inspectOrder.arrived_date_time
                      ? formatDateTime(inspectOrder.arrived_date_time)
                      : 'Not yet arrived'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3">
                <div>
                  <p className="text-[10px] font-bold uppercase text-slate-400">
                    Clinical Indication
                  </p>
                  <p className="mt-0.5 text-slate-700">
                    {inspectOrder.clinical_indication || 'None documented'}
                  </p>
                </div>
                <AllergyBadge
                  allergy={inspectOrder.allergy_status}
                  contrastReaction={inspectOrder.contrast_reaction_history}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
              {inspectOrder.order_status !== 'Completed' &&
                inspectOrder.order_status !== 'Cancelled' && (
                  <button
                    type="button"
                    disabled={!canSchedule}
                    onClick={() => openScheduleModal(inspectOrder)}
                    className="rounded-lg border border-sky-300 bg-sky-50 px-3.5 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Reschedule
                  </button>
                )}
              {inspectOrder.order_status === 'Scheduled' && (
                <button
                  type="button"
                  disabled={!canArrive || arrivingId === inspectOrder.record_id}
                  onClick={() => handleMarkArrived(inspectOrder)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {arrivingId === inspectOrder.record_id
                    ? 'Checking in…'
                    : 'Mark Arrived'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Schedule / Reschedule Modal */}
      {modalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                  <CalendarClock className="h-4 w-4 text-sky-600" />
                  {modalOrder.scheduled_date_time
                    ? `Reschedule ${modalOrder.accession_number}`
                    : `Schedule ${modalOrder.accession_number}`}
                </h3>
                <p className="text-xs text-slate-500">
                  Syncs DICOM MWL (.wl) to Orthanc Active and emits HL7 SIU^S12
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOrder(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitSchedule} className="space-y-4 p-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div>
                  <p className="font-bold text-slate-900">
                    {modalOrder.patient_name}{' '}
                    <span className="font-mono font-normal text-slate-500">
                      ({modalOrder.mrn})
                    </span>
                  </p>
                  <div className="mt-1 flex items-center gap-1.5">
                    <ModalityBadge modality={modalOrder.modality} />
                    <span className="font-medium text-slate-700">
                      {modalOrder.requested_procedure_description}
                    </span>
                  </div>
                </div>
                <PriorityBadge priority={modalOrder.priority} />
              </div>

              {modalError && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-rose-900">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  <div>
                    <p className="font-bold">Cannot Confirm Appointment</p>
                    <p className="mt-0.5">{modalError}</p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Appointment Date *
                  </label>
                  <input
                    required
                    type="date"
                    value={schedDate}
                    onChange={(e) => {
                      setSchedDate(e.target.value);
                      setModalError(null);
                    }}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Time Slot (30-min) *
                  </label>
                  <select
                    required
                    value={schedTime}
                    onChange={(e) => {
                      setSchedTime(e.target.value);
                      setModalError(null);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs font-medium text-slate-900 focus:border-sky-600 focus:outline-none"
                  >
                    {timeOptions.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Modality Room *
                  </label>
                  <select
                    required
                    value={schedRoom}
                    onChange={(e) => {
                      handleRoomSelectChange(e.target.value);
                      setModalError(null);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-sky-600 focus:outline-none"
                  >
                    {roomOptions.map((r) => (
                      <option key={`${r.room}-${r.ae_title}`} value={r.room}>
                        {r.room}
                        {r.modalities.length > 0
                          ? ` (${r.modalities.join('/')})`
                          : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Station AE Title
                  </label>
                  <input
                    value={schedAeTitle}
                    onChange={(e) => {
                      setSchedAeTitle(e.target.value);
                      setModalError(null);
                    }}
                    placeholder="e.g. DAL_CT_01"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  onClick={() => setModalOrder(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingSchedule}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  {submittingSchedule ? 'Scheduling…' : 'Confirm Appointment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* AI Schedule Review & Confirmation Modal */}
      {reviewProposal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-purple-300 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-purple-200 bg-purple-50 px-5 py-4">
              <div>
                <h3 className="flex flex-wrap items-center gap-2 text-base font-bold text-purple-950">
                  <Sparkles className="h-4 w-4 text-purple-600" />
                  AI Schedule Review &amp; Confirmation — {reviewProposal.accession_number}
                  <span className="rounded-full bg-purple-600 px-2 py-0.5 text-[11px] font-bold text-white">
                    {reviewProposal.confidence_score}% Confidence
                  </span>
                  {reviewProposal.payload?.llm_mode && (
                    <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-purple-800 ring-1 ring-purple-200">
                      {reviewProposal.payload.llm_mode === 'openai'
                        ? `OpenAI (${reviewProposal.payload.llm_model || 'gpt-5'})`
                        : 'Rules Fallback'}
                    </span>
                  )}
                </h3>
                <p className="text-xs text-purple-800">
                  Thread <span className="font-mono">{reviewProposal.thread_id}</span> · Record{' '}
                  <span className="font-mono">{reviewProposal.record_id}</span>
                </p>
              </div>
              <button
                type="button"
                disabled={submittingAiAction !== null}
                onClick={() => setReviewProposal(null)}
                className="rounded-lg p-1 text-purple-600 hover:bg-purple-100 disabled:opacity-40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
              {/* Patient & Procedure Summary */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {reviewProposal.order?.patient_name || reviewProposal.record_id}
                    {reviewProposal.order?.mrn && (
                      <span className="ml-2 font-mono text-xs font-normal text-slate-500">
                        ({reviewProposal.order.mrn})
                      </span>
                    )}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {reviewProposal.order?.modality && (
                      <ModalityBadge modality={reviewProposal.order.modality} />
                    )}
                    <span className="font-medium text-slate-800">
                      {reviewProposal.order?.requested_procedure_description || 'Radiology Order'}
                    </span>
                  </div>
                  {reviewProposal.order?.clinical_indication && (
                    <p className="mt-1 text-[11px] text-slate-600">
                      Indication: {reviewProposal.order.clinical_indication}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {reviewProposal.order?.priority && (
                    <PriorityBadge priority={reviewProposal.order.priority} />
                  )}
                  {reviewProposal.order && (
                    <AllergyBadge
                      allergy={reviewProposal.order.allergy_status}
                      contrastReaction={reviewProposal.order.contrast_reaction_history}
                    />
                  )}
                </div>
              </div>

              {/* Proposed Slot Highlight */}
              <div className="rounded-xl border border-dashed border-purple-400 bg-purple-50/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-purple-700">
                      AI Proposed Appointment Slot
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-purple-950">
                      {reviewProposal.proposed_date} at {reviewProposal.proposed_time} ·{' '}
                      {reviewProposal.proposed_room}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-purple-800">
                      AE: {reviewProposal.proposed_ae_title}
                      {reviewProposal.proposed_floor
                        ? ` · Floor: ${reviewProposal.proposed_floor}`
                        : ''}
                    </p>
                  </div>
                  <span className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-purple-900 ring-1 ring-purple-200">
                    Pending Confirmation
                  </span>
                </div>
                {(reviewProposal.rationale ||
                  reviewProposal.payload?.proposed_slot?.rationale) && (
                  <p className="mt-2 rounded-lg bg-white/80 px-3 py-2 text-[11px] text-purple-950 ring-1 ring-purple-200/70">
                    <span className="font-bold">AI Rationale:</span>{' '}
                    {reviewProposal.rationale ||
                      reviewProposal.payload?.proposed_slot?.rationale}
                  </p>
                )}
              </div>

              {/* 3-Agent LangGraph Summary */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {/* Agent 1: Referral Completeness */}
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold text-slate-900">1. Referral Completeness</p>
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${completenessBadgeClass(
                        reviewProposal.payload?.completeness?.status ||
                          reviewProposal.completeness_status ||
                          undefined
                      )}`}
                    >
                      {reviewProposal.payload?.completeness?.status ||
                        reviewProposal.completeness_status ||
                        'complete'}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1.5 text-[11px] text-slate-700">
                    <p>
                      <span className="font-semibold">ACR Score:</span>{' '}
                      <span className="font-mono font-bold">
                        {reviewProposal.payload?.completeness?.acr_appropriateness_score ?? '—'}/9
                      </span>
                    </p>
                    <p>
                      <span className="font-semibold">Prior Auth:</span>{' '}
                      {reviewProposal.payload?.completeness?.prior_auth_required
                        ? `Required (${reviewProposal.payload?.completeness?.auth_status || 'Pending'})`
                        : reviewProposal.payload?.completeness?.auth_status || 'Not Required'}
                    </p>
                    {reviewProposal.payload?.completeness?.summary && (
                      <p className="text-slate-600">
                        {reviewProposal.payload.completeness.summary}
                      </p>
                    )}
                    {(reviewProposal.payload?.completeness?.missing_items?.length ?? 0) > 0 && (
                      <div className="rounded bg-amber-50 p-2 text-amber-900 ring-1 ring-amber-200">
                        <p className="font-bold">Missing Items:</p>
                        <ul className="mt-0.5 list-disc pl-4">
                          {reviewProposal.payload!.completeness.missing_items.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {(reviewProposal.payload?.completeness?.duplicate_warnings?.length ?? 0) >
                      0 && (
                      <div className="rounded bg-rose-50 p-2 text-rose-900 ring-1 ring-rose-200">
                        <p className="font-bold">Duplicate Warnings:</p>
                        <ul className="mt-0.5 list-disc pl-4">
                          {reviewProposal.payload!.completeness.duplicate_warnings.map(
                            (w, idx) => (
                              <li key={idx}>{w}</li>
                            )
                          )}
                        </ul>
                      </div>
                    )}
                    {reviewProposal.payload?.completeness?.referrer_query && (
                      <p className="rounded bg-slate-50 p-2 italic text-slate-700 ring-1 ring-slate-200">
                        Referrer Query: {reviewProposal.payload.completeness.referrer_query}
                      </p>
                    )}
                  </div>
                </div>

                {/* Agent 2: Scheduling & Capacity */}
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold text-slate-900">2. Scheduling &amp; Capacity</p>
                    <span className="rounded bg-purple-50 px-2 py-0.5 font-mono text-[10px] font-bold text-purple-800 ring-1 ring-purple-200">
                      Score {reviewProposal.payload?.proposed_slot?.score ?? reviewProposal.confidence_score}
                    </span>
                  </div>
                  <div className="mt-2 space-y-2 text-[11px] text-slate-700">
                    <div className="rounded-lg border border-purple-200 bg-purple-50/50 p-2">
                      <p className="font-bold text-purple-950">
                        {reviewProposal.proposed_date} {reviewProposal.proposed_time}
                      </p>
                      <p className="text-purple-900">{reviewProposal.proposed_room}</p>
                      <p className="font-mono text-[10px] text-purple-700">
                        {reviewProposal.proposed_ae_title}
                      </p>
                    </div>
                    <div>
                      <p className="mb-1 font-semibold text-slate-700">
                        Alternative Slots (click to modify):
                      </p>
                      {(reviewProposal.payload?.alternative_slots?.length ?? 0) === 0 ? (
                        <p className="text-slate-400">No alternative slots returned.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {reviewProposal.payload!.alternative_slots.map((alt, idx) => (
                            <button
                              key={`${alt.date}-${alt.time}-${alt.room}-${idx}`}
                              type="button"
                              disabled={!canSchedule}
                              onClick={() => selectAlternativeSlot(alt)}
                              className={`w-full rounded-lg border p-2 text-left transition ${
                                modDate === alt.date &&
                                modTime === alt.time.slice(0, 5) &&
                                modRoom === alt.room
                                  ? 'border-emerald-400 bg-emerald-50 text-emerald-950'
                                  : 'border-slate-200 bg-slate-50 hover:border-purple-300 hover:bg-purple-50/50'
                              } disabled:cursor-default disabled:opacity-75`}
                            >
                              <div className="flex items-center justify-between font-semibold">
                                <span>
                                  {alt.date} {alt.time}
                                </span>
                                <span className="font-mono text-[10px] text-slate-500">
                                  Score {alt.score}
                                </span>
                              </div>
                              <p className="truncate text-[10px] text-slate-600">{alt.room}</p>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Agent 3: Patient Preparation */}
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold text-slate-900">3. Patient Preparation</p>
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${readinessBadgeClass(
                        reviewProposal.payload?.preparation?.readiness_status ||
                          reviewProposal.readiness_status ||
                          undefined
                      )}`}
                    >
                      {reviewProposal.payload?.preparation?.readiness_status ||
                        reviewProposal.readiness_status ||
                        'ready'}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1.5 text-[11px] text-slate-700">
                    {(reviewProposal.payload?.preparation?.contrast_premed_required ||
                      reviewProposal.payload?.preparation?.escalation_required) && (
                      <div className="flex flex-wrap gap-1">
                        {reviewProposal.payload?.preparation?.contrast_premed_required && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                            <ShieldAlert className="h-3 w-3" />
                            Contrast Premed
                          </span>
                        )}
                        {reviewProposal.payload?.preparation?.escalation_required && (
                          <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-900">
                            Escalation Required
                          </span>
                        )}
                      </div>
                    )}
                    {(reviewProposal.payload?.preparation?.prep_instructions?.length ?? 0) > 0 && (
                      <div>
                        <p className="font-semibold text-slate-800">Prep Instructions:</p>
                        <ul className="mt-0.5 list-disc pl-4 text-slate-600">
                          {reviewProposal.payload!.preparation.prep_instructions.map((ins, i) => (
                            <li key={i}>{ins}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {(reviewProposal.payload?.preparation?.outstanding_items?.length ?? 0) > 0 && (
                      <div className="rounded bg-amber-50 p-2 text-amber-900 ring-1 ring-amber-200">
                        <p className="font-bold">Outstanding Items:</p>
                        <ul className="mt-0.5 list-disc pl-4">
                          {reviewProposal.payload!.preparation.outstanding_items.map((it, i) => (
                            <li key={i}>{it}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {(reviewProposal.payload?.preparation?.reminder_schedule?.length ?? 0) > 0 && (
                      <div>
                        <p className="font-semibold text-slate-800">Reminder Schedule:</p>
                        <ul className="mt-0.5 space-y-0.5 text-[10px] text-slate-600">
                          {reviewProposal.payload!.preparation.reminder_schedule.map((rem, i) => (
                            <li key={i} className="flex items-center justify-between gap-1">
                              <span>
                                {rem.timing ||
                                  (rem.offset_hours !== undefined
                                    ? `${rem.offset_hours}h`
                                    : 'Reminder')}{' '}
                                · {rem.channel}
                              </span>
                              <span className="font-mono text-slate-500">{rem.status}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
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
                    {reviewProposal.payload?.audit_trace?.length ?? 0} steps)
                  </span>
                  <span className="font-mono text-[10px] font-normal text-slate-500">
                    SqliteSaver Checkpoint
                  </span>
                </button>
                {auditTraceOpen && (
                  <div className="border-t border-slate-200 px-3.5 py-2.5">
                    {(reviewProposal.payload?.audit_trace?.length ?? 0) === 0 ? (
                      <p className="text-[11px] text-slate-500">
                        No trace entries recorded.
                      </p>
                    ) : (
                      <ol className="list-decimal space-y-1 pl-4 font-mono text-[11px] text-slate-700">
                        {reviewProposal.payload!.audit_trace.map((entry, idx) => (
                          <li key={idx}>{formatAuditEntry(entry)}</li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </div>

              {aiModalError && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-rose-900">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  <div>
                    <p className="font-bold">Cannot Confirm AI Proposal</p>
                    <p className="mt-0.5">{aiModalError}</p>
                  </div>
                </div>
              )}

              {/* Coordinator Modify / Notes Panel */}
              {canSchedule ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="mb-2.5 flex items-center justify-between">
                    <p className="font-bold text-slate-800">
                      Coordinator Adjustment &amp; Notes (used for Modify &amp; Confirm)
                    </p>
                    {modifyMode && (
                      <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        Modified Slot Ready
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Date
                      </label>
                      <input
                        type="date"
                        value={modDate}
                        onChange={(e) => {
                          setModDate(e.target.value);
                          setModifyMode(true);
                          setAiModalError(null);
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Time Slot
                      </label>
                      <select
                        value={modTime}
                        onChange={(e) => {
                          setModTime(e.target.value);
                          setModifyMode(true);
                          setAiModalError(null);
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                      >
                        {aiModTimeOptions.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Modality Room
                      </label>
                      <select
                        value={modRoom}
                        onChange={(e) => {
                          handleModRoomChange(e.target.value);
                          setModifyMode(true);
                          setAiModalError(null);
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        {aiModRoomOptions.map((r) => (
                          <option key={`${r.room}-${r.ae_title}`} value={r.room}>
                            {r.room}
                            {r.ae_title ? ` (${r.ae_title})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Station AE Title
                      </label>
                      <input
                        value={modAeTitle}
                        onChange={(e) => {
                          setModAeTitle(e.target.value);
                          setModifyMode(true);
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        Coordinator Decision Notes (optional)
                      </label>
                      <input
                        value={decisionNotes}
                        onChange={(e) => setDecisionNotes(e.target.value)}
                        placeholder="e.g. Patient requested ground floor access / confirmed prep"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <strong>Read-only Review:</strong> Signed in as{' '}
                  <span className="font-mono">{currentUser?.role || 'Staff'}</span>. An{' '}
                  <strong>ADMIN</strong> or <strong>Scheduling Coordinator</strong> is required to
                  Confirm, Modify, or Reject AI scheduling proposals.
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={submittingAiAction !== null}
                onClick={() => setReviewProposal(null)}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                Close
              </button>

              {canSchedule && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={submittingAiAction !== null}
                    onClick={() => handleAiDecision('reject')}
                    className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                  >
                    {submittingAiAction === 'reject' ? 'Rejecting…' : 'Reject'}
                  </button>
                  <button
                    type="button"
                    disabled={submittingAiAction !== null}
                    onClick={() => handleAiDecision('modify')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                    {submittingAiAction === 'modify'
                      ? 'Modifying…'
                      : 'Modify & Confirm'}
                  </button>
                  <button
                    type="button"
                    disabled={submittingAiAction !== null}
                    onClick={() => handleAiDecision('confirm')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-700 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {submittingAiAction === 'confirm'
                      ? 'Confirming…'
                      : 'Confirm AI Schedule'}
                  </button>
                </div>
              )}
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
