'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Eye,
  MapPin,
  RefreshCw,
  UserCheck,
  X,
} from 'lucide-react';
import {
  AllergyBadge,
  ModalityBadge,
  PriorityBadge,
  formatDateTime,
} from '@/components/ClinicalBadges';
import { ToastStack, type ToastMessage } from '@/components/Toast';
import type {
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

export default function SchedulePage() {
  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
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
    currentUser?.role === 'TECHNOLOGIST' ||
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
  const gridRooms: ScheduleRoom[] = useMemo(() => {
    if (showAllRooms) return allRooms;
    return activeDayRooms.length > 0 ? activeDayRooms : allRooms;
  }, [showAllRooms, activeDayRooms, allRooms]);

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

      {/* Section 1: Unscheduled Orders Queue */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Unscheduled Orders Queue ({unscheduled.length})
            </h2>
          </div>
          {!canSchedule && (
            <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
              Read-only ({currentUser?.role || 'Staff'}) — ADMIN or Scheduling Coordinator required to schedule
            </span>
          )}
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
                  <th className="px-4 py-2.5">Priority</th>
                  <th className="px-4 py-2.5">Accession</th>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">Procedure & Modality</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Ordered</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {unscheduled.map((o) => (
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
                      <div className="flex items-center gap-1.5">
                        <ModalityBadge modality={o.modality} />
                        <span className="font-medium text-slate-800">
                          {o.requested_procedure_description}
                        </span>
                      </div>
                      {o.clinical_indication && (
                        <p className="mt-0.5 max-w-xs truncate text-[11px] text-slate-500">
                          {o.clinical_indication}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ScheduleStatusBadge status={o.order_status} />
                    </td>
                    <td className="px-4 py-3 text-slate-500">
                      {formatDateTime(o.order_date_time)}
                    </td>
                    <td className="px-4 py-3 text-right">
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
                    </td>
                  </tr>
                ))}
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
              Arrival check-in enabled for ADMIN, TECHNOLOGIST &amp; Scheduling Coordinator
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
                  <th className="px-4 py-2.5">Time</th>
                  <th className="px-4 py-2.5">Priority</th>
                  <th className="px-4 py-2.5">Accession</th>
                  <th className="px-4 py-2.5">Patient</th>
                  <th className="px-4 py-2.5">Procedure</th>
                  <th className="px-4 py-2.5">Room / AE Title</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {arrivalQueue.map((o) => (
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
                              : 'Only ADMIN, TECHNOLOGIST, or Scheduling Coordinator can mark arrived'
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
            <div className="flex items-center gap-2">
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

            {allRooms.length > activeDayRooms.length && activeDayRooms.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllRooms((v) => !v)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
              >
                {showAllRooms
                  ? `Active Rooms Only (${activeDayRooms.length})`
                  : `Show All Rooms (${allRooms.length})`}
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
                  <th className="sticky left-0 z-10 w-20 border-b border-r border-slate-200 bg-slate-100 px-3 py-2.5 font-mono">
                    Time
                  </th>
                  {gridRooms.map((r) => (
                    <th
                      key={`${r.room}-${r.ae_title}`}
                      className="min-w-[190px] border-b border-r border-slate-200 px-3 py-2"
                    >
                      <div className="font-bold text-slate-900">{r.room}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] font-normal text-slate-500">
                        <span>{r.ae_title}</span>
                        {r.modalities.length > 0 && (
                          <span className="rounded bg-white px-1 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200">
                            {r.modalities.join(', ')}
                          </span>
                        )}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {TIME_SLOTS.map((slot) => (
                  <tr key={slot} className="hover:bg-slate-50/50">
                    <td className="sticky left-0 z-10 border-b border-r border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] font-semibold text-slate-600">
                      {slot}
                    </td>
                    {gridRooms.map((r) => {
                      const matches = dayOrders.filter((o) => {
                        if (getSlotBucket(o.scheduled_date_time) !== slot) return false;
                        const roomMatch =
                          (o.scheduled_location || '').trim() === r.room;
                        const aeMatch =
                          (o.scheduled_station_ae_title || '').trim() === r.ae_title;
                        return roomMatch || aeMatch;
                      });
                      return (
                        <td
                          key={`${slot}-${r.room}-${r.ae_title}`}
                          className="border-b border-r border-slate-200 p-1.5 align-top"
                        >
                          {matches.length === 0 ? (
                            <div className="h-6" />
                          ) : (
                            <div className="space-y-1">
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

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
