import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import {
  getAgentHealth,
  hydrateAiProposalRow,
  sendAgentDecision,
  type RawAiProposalRow,
} from '@/lib/order-access-client';
import { syncOrderToActiveMwl } from '@/lib/pacs-client';
import { hydrateOrderRow, ORDER_WITH_CONTEXT_SELECT } from '@/lib/queries';
import { stripFloorTag, withFloorTag } from '@/lib/room-floors';
import type {
  AiScheduleProposal,
  Patient,
  RadiologyOrder,
  RadiologyOrderWithContext,
  ScheduleRoom,
} from '@/lib/types';

function collectRooms(
  rows: Array<{
    scheduled_location: string | null;
    scheduled_station_ae_title: string | null;
    modality: string;
  }>
): ScheduleRoom[] {
  const map = new Map<string, { room: string; ae_title: string; modalities: Set<string> }>();
  for (const r of rows) {
    const room = (r.scheduled_location || '').trim();
    const ae = (r.scheduled_station_ae_title || '').trim();
    if (!room && !ae) continue;
    const key = `${room}||${ae}`;
    if (!map.has(key)) {
      map.set(key, {
        room: room || ae,
        ae_title: ae || room,
        modalities: new Set<string>(),
      });
    }
    if (r.modality) {
      map.get(key)!.modalities.add(r.modality);
    }
  }
  return Array.from(map.values())
    .map((entry) => ({
      room: entry.room,
      ae_title: entry.ae_title,
      modalities: Array.from(entry.modalities).sort(),
    }))
    .sort((a, b) => a.room.localeCompare(b.room));
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
  ]);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const dateParam = searchParams.get('date')?.trim();
  const date =
    dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : new Date().toISOString().slice(0, 10);

  const db = getDb();

  const rawUnscheduled = db
    .prepare(
      `${ORDER_WITH_CONTEXT_SELECT}
       WHERE (o.order_status = 'Ordered' OR o.scheduled_date_time IS NULL OR TRIM(o.scheduled_date_time) = '')
         AND o.order_status != 'Cancelled'
       ORDER BY o.order_date_time DESC, o.rowid DESC`
    )
    .all() as Parameters<typeof hydrateOrderRow>[0][];

  const rawDayOrders = db
    .prepare(
      `${ORDER_WITH_CONTEXT_SELECT}
       WHERE substr(o.scheduled_date_time, 1, 10) = ?
         AND o.order_status != 'Cancelled'
       ORDER BY o.scheduled_date_time DESC, o.rowid DESC`
    )
    .all(date) as Parameters<typeof hydrateOrderRow>[0][];

  const allRoomRows = db
    .prepare(
      `SELECT DISTINCT scheduled_location, scheduled_station_ae_title, modality
       FROM radiology_orders
       WHERE scheduled_location IS NOT NULL OR scheduled_station_ae_title IS NOT NULL`
    )
    .all() as Array<{
    scheduled_location: string | null;
    scheduled_station_ae_title: string | null;
    modality: string;
  }>;

  const orderDates = db
    .prepare(
      `SELECT substr(scheduled_date_time, 1, 10) AS date, COUNT(*) AS count
       FROM radiology_orders
       WHERE scheduled_date_time IS NOT NULL
         AND TRIM(scheduled_date_time) != ''
         AND order_status != 'Cancelled'
       GROUP BY substr(scheduled_date_time, 1, 10)
       ORDER BY date ASC`
    )
    .all() as Array<{ date: string; count: number }>;

  const pendingProposalDates = db
    .prepare(
      `SELECT proposed_date AS date, COUNT(*) AS count
       FROM ai_schedule_proposals
       WHERE status = 'PENDING_CONFIRMATION'
         AND proposed_date IS NOT NULL
         AND TRIM(proposed_date) != ''
       GROUP BY proposed_date`
    )
    .all() as Array<{ date: string; count: number }>;

  const availableDateMap = new Map<string, number>();
  for (const row of orderDates) {
    if (row.date) {
      availableDateMap.set(row.date, (availableDateMap.get(row.date) ?? 0) + row.count);
    }
  }
  for (const row of pendingProposalDates) {
    if (row.date) {
      availableDateMap.set(row.date, (availableDateMap.get(row.date) ?? 0) + row.count);
    }
  }
  const availableDates = Array.from(availableDateMap.entries())
    .map(([d, count]) => ({ date: d, count }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const dayOrders = rawDayOrders.map(hydrateOrderRow);
  const rooms = collectRooms(
    dayOrders.map((o) => ({
      scheduled_location: o.scheduled_location,
      scheduled_station_ae_title: o.scheduled_station_ae_title,
      modality: o.modality,
    }))
  );
  const allRooms = collectRooms(allRoomRows);

  const pendingProposalRows = db
    .prepare(
      `SELECT *
       FROM ai_schedule_proposals
       WHERE status = 'PENDING_CONFIRMATION'
       ORDER BY proposed_date ASC, proposed_time ASC, id DESC`
    )
    .all() as RawAiProposalRow[];

  const proposalOrderMap = new Map<string, RadiologyOrderWithContext>();
  const unscheduledHydrated = rawUnscheduled.map(hydrateOrderRow);
  for (const ord of unscheduledHydrated) {
    proposalOrderMap.set(ord.record_id, ord);
  }
  const missingOrderIds = Array.from(
    new Set(
      pendingProposalRows
        .map((r) => r.record_id)
        .filter((id) => !proposalOrderMap.has(id))
    )
  );
  if (missingOrderIds.length > 0) {
    const placeholders = missingOrderIds.map(() => '?').join(',');
    const extraOrders = db
      .prepare(
        `${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id IN (${placeholders})`
      )
      .all(...missingOrderIds) as Parameters<typeof hydrateOrderRow>[0][];
    for (const row of extraOrders) {
      const hydrated = hydrateOrderRow(row);
      proposalOrderMap.set(hydrated.record_id, hydrated);
    }
  }

  const aiProposals: AiScheduleProposal[] = pendingProposalRows.map((row) =>
    hydrateAiProposalRow(row, proposalOrderMap.get(row.record_id))
  );

  const agentHealth = await getAgentHealth();

  return NextResponse.json({
    date,
    unscheduled: unscheduledHydrated,
    dayOrders,
    rooms,
    allRooms,
    availableDates,
    aiProposals,
    agentHealth,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'SCHEDULING_COORDINATOR']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      record_id?: string;
      date?: string;
      time?: string;
      room?: string;
      ae_title?: string;
    };

    const recordId = body.record_id?.trim();
    const date = body.date?.trim();
    const time = body.time?.trim();
    const room = body.room?.trim();

    if (!recordId || !date || !time || !room) {
      return NextResponse.json(
        { error: 'record_id, date, time, and room are required' },
        { status: 400 }
      );
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}/.test(time)) {
      return NextResponse.json(
        { error: 'date must be YYYY-MM-DD and time must be HH:MM' },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder | undefined;
    if (!existing) {
      return NextResponse.json(
        { error: `Order ${recordId} not found` },
        { status: 404 }
      );
    }

    const hhmm = time.slice(0, 5);
    const scheduledDateTime = `${date}T${hhmm}:00`;
    const slotPrefix = `${date}T${hhmm}`;
    const normalizedRoom = withFloorTag(room);
    const baseRoom = stripFloorTag(room);
    const aeTitle =
      body.ae_title?.trim() ||
      existing.scheduled_station_ae_title ||
      `DAL_${existing.modality}_01`;

    const conflict = db
      .prepare(
        `SELECT record_id, accession_number, scheduled_location, scheduled_station_ae_title
         FROM radiology_orders
         WHERE record_id != ?
           AND order_status != 'Cancelled'
           AND substr(scheduled_date_time, 1, 16) = ?
           AND (scheduled_location = ? OR scheduled_location = ? OR scheduled_station_ae_title = ?)
         LIMIT 1`
      )
      .get(recordId, slotPrefix, normalizedRoom, baseRoom, aeTitle) as
      | { record_id: string; accession_number: string }
      | undefined;

    if (conflict) {
      return NextResponse.json(
        {
          error: `Time slot conflict: ${normalizedRoom} (${aeTitle}) is already booked at ${hhmm} on ${date} (${conflict.accession_number})`,
        },
        { status: 409 }
      );
    }

    const ts = nowIso();
    db.prepare(
      `UPDATE radiology_orders
       SET scheduled_date_time = ?,
           scheduled_location = ?,
           scheduled_station_ae_title = ?,
           order_status = 'Scheduled',
           sps_status = 'SCHEDULED',
           last_updated_date_time = ?
       WHERE record_id = ?`
    ).run(scheduledDateTime, normalizedRoom, aeTitle, ts, recordId);

    // Supersede any pending AI proposal for this order when manually scheduled
    const pendingProposals = db
      .prepare(
        `SELECT id, thread_id, proposed_date, proposed_time, proposed_room, proposed_ae_title
         FROM ai_schedule_proposals
         WHERE record_id = ? AND status = 'PENDING_CONFIRMATION'`
      )
      .all(recordId) as Array<{
      id: number;
      thread_id: string;
      proposed_date: string;
      proposed_time: string;
      proposed_room: string;
      proposed_ae_title: string;
    }>;

    for (const pending of pendingProposals) {
      const matchedExactSlot =
        pending.proposed_date === date &&
        pending.proposed_time.slice(0, 5) === hhmm &&
        (withFloorTag(pending.proposed_room) === normalizedRoom ||
          pending.proposed_ae_title === aeTitle);
      const nextStatus = matchedExactSlot ? 'CONFIRMED' : 'REJECTED';
      db.prepare(
        `UPDATE ai_schedule_proposals
         SET status = ?,
             reviewed_by = ?,
             reviewed_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(nextStatus, auth.user.username, ts, ts, pending.id);

      void sendAgentDecision(pending.thread_id, {
        decision: matchedExactSlot ? 'confirm' : 'reject',
        actor: auth.user.username,
        notes: matchedExactSlot
          ? 'Confirmed via manual schedule'
          : `Superseded by manual schedule at ${date} ${hhmm} in ${normalizedRoom}`,
      });
    }

    const updatedOrder = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder;
    const patient = db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(updatedOrder.mrn) as Patient;

    writeAuditLog(db, {
      event_type: 'ORDER_SCHEDULED',
      actor_username: auth.user.username,
      record_id: recordId,
      accession_number: updatedOrder.accession_number,
      study_instance_uid: updatedOrder.study_instance_uid,
      details: `Scheduled ${updatedOrder.accession_number} at ${scheduledDateTime} in ${normalizedRoom} (${aeTitle})`,
    });

    const hl7 = emitHl7Message(db, {
      type: 'SIU^S12',
      order: updatedOrder,
      patient,
      actorUsername: auth.user.username,
    });

    const mwlSync = await syncOrderToActiveMwl(updatedOrder, patient);
    writeAuditLog(db, {
      event_type: mwlSync.synced ? 'MWL_SYNC_PUSHED' : 'MWL_SYNC_OFFLINE',
      actor_username: auth.user.username,
      record_id: updatedOrder.record_id,
      accession_number: updatedOrder.accession_number,
      study_instance_uid: updatedOrder.study_instance_uid,
      target_tier: 'ACTIVE',
      details: mwlSync.message,
    });

    return NextResponse.json({
      order: hydrateOrderRow(
        db
          .prepare(`${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id = ? LIMIT 1`)
          .get(recordId) as Parameters<typeof hydrateOrderRow>[0]
      ),
      mwlSync,
      hl7,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to schedule order' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'SCHEDULING_COORDINATOR']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      record_id?: string;
      action?: string;
    };

    const recordId = body.record_id?.trim();
    if (!recordId || body.action !== 'ARRIVE') {
      return NextResponse.json(
        { error: "record_id and action='ARRIVE' are required" },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder | undefined;
    if (!existing) {
      return NextResponse.json(
        { error: `Order ${recordId} not found` },
        { status: 404 }
      );
    }

    const ts = nowIso();
    db.prepare(
      `UPDATE radiology_orders
       SET order_status = 'Arrived',
           arrived_date_time = ?,
           last_updated_date_time = ?
       WHERE record_id = ?`
    ).run(ts, ts, recordId);

    const updatedOrder = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder;
    const patient = db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(updatedOrder.mrn) as Patient;

    emitHl7Message(db, {
      type: 'ORM^O01',
      order: updatedOrder,
      patient,
      actorUsername: auth.user.username,
    });

    writeAuditLog(db, {
      event_type: 'PATIENT_ARRIVED',
      actor_username: auth.user.username,
      record_id: recordId,
      accession_number: updatedOrder.accession_number,
      study_instance_uid: updatedOrder.study_instance_uid,
      details: `Patient ${updatedOrder.mrn} checked in / arrived for ${updatedOrder.accession_number}`,
    });

    const hydrated = hydrateOrderRow(
      db
        .prepare(`${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id = ? LIMIT 1`)
        .get(recordId) as Parameters<typeof hydrateOrderRow>[0]
    );

    return NextResponse.json({ order: hydrated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to mark arrived' },
      { status: 500 }
    );
  }
}
