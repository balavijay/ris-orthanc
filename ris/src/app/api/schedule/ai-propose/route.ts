import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  buildProject4OrderPayload,
  getAgentHealth,
  getOccupiedSlots,
  getPatientRecentOrders,
  hydrateAiProposalRow,
  proposeScheduleBatch,
  proposeScheduleForOrder,
  saveAiProposal,
} from '@/lib/order-access-client';
import { hydrateOrderRow, ORDER_WITH_CONTEXT_SELECT } from '@/lib/queries';
import type {
  AiScheduleProposal,
  AiScheduleProposalPayload,
  Encounter,
  Patient,
  RadiologyOrder,
  RadiologyOrderWithContext,
} from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'SCHEDULING_COORDINATOR']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      record_id?: string;
      date?: string;
    };

    const recordId = body.record_id?.trim() || undefined;
    const dateParam = body.date?.trim();
    const targetDate =
      dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
        ? dateParam
        : undefined;

    const db = getDb();

    let targetOrders: RadiologyOrder[] = [];
    if (recordId) {
      const order = db
        .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
        .get(recordId) as RadiologyOrder | undefined;
      if (!order) {
        return NextResponse.json(
          { error: `Order ${recordId} not found` },
          { status: 404 }
        );
      }
      if (order.order_status === 'Cancelled') {
        return NextResponse.json(
          { error: `Order ${recordId} is Cancelled and cannot be scheduled` },
          { status: 400 }
        );
      }
      targetOrders = [order];
    } else {
      targetOrders = db
        .prepare(
          `SELECT o.*
           FROM radiology_orders o
           WHERE (o.order_status = 'Ordered' OR o.scheduled_date_time IS NULL OR TRIM(o.scheduled_date_time) = '')
             AND o.order_status != 'Cancelled'
             AND NOT EXISTS (
               SELECT 1 FROM ai_schedule_proposals p
               WHERE p.record_id = o.record_id AND p.status = 'PENDING_CONFIRMATION'
             )
           ORDER BY o.order_date_time DESC, o.rowid DESC`
        )
        .all() as RadiologyOrder[];
    }

    const agentHealth = await getAgentHealth();

    if (targetOrders.length === 0) {
      return NextResponse.json({
        proposals: [],
        agentHealth,
        message: 'No unscheduled orders waiting for AI proposal',
      });
    }

    if (!agentHealth.online) {
      return NextResponse.json(
        {
          offline: true,
          error:
            agentHealth.error ||
            'Order & Access Agent (:8090) is offline. Start Project 4 to generate AI schedule proposals.',
          proposals: [],
          agentHealth,
        },
        { status: 503 }
      );
    }

    const occupiedSlots = getOccupiedSlots(db);
    const requestItems = targetOrders.map((order) => {
      const patient = db
        .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
        .get(order.mrn) as Patient | undefined;
      const encounter = db
        .prepare('SELECT * FROM encounters WHERE encounter_id = ? LIMIT 1')
        .get(order.encounter_id) as Encounter | undefined;
      return {
        order: buildProject4OrderPayload(order, patient, encounter),
        ...(targetDate ? { target_date: targetDate } : {}),
        occupied_slots: occupiedSlots,
        patient_recent_orders: getPatientRecentOrders(
          db,
          order.mrn,
          order.record_id
        ),
      };
    });

    let generatedPayloads: AiScheduleProposalPayload[] = [];
    if (requestItems.length === 1) {
      const single = await proposeScheduleForOrder(requestItems[0]);
      if (!single.ok || !single.proposal) {
        const status = single.timedOut ? 504 : single.offline ? 503 : 502;
        return NextResponse.json(
          {
            offline: single.offline,
            timedOut: Boolean(single.timedOut),
            error: single.error || 'Failed to generate AI schedule proposal',
            proposals: [],
            agentHealth: single.offline
              ? { ...agentHealth, online: false, error: single.error ?? null }
              : agentHealth,
          },
          { status }
        );
      }
      generatedPayloads = [single.proposal];
    } else {
      const batch = await proposeScheduleBatch(requestItems);
      if (!batch.ok) {
        const status = batch.timedOut ? 504 : batch.offline ? 503 : 502;
        return NextResponse.json(
          {
            offline: batch.offline,
            timedOut: Boolean(batch.timedOut),
            error: batch.error || 'Failed to generate AI schedule proposals',
            proposals: [],
            agentHealth: batch.offline
              ? { ...agentHealth, online: false, error: batch.error ?? null }
              : agentHealth,
          },
          { status }
        );
      }
      generatedPayloads = batch.proposals;
    }

    const orderByRecordId = new Map(targetOrders.map((o) => [o.record_id, o]));
    const savedRows = generatedPayloads
      .map((payload) => {
        const order =
          orderByRecordId.get(payload.record_id) ||
          (targetOrders.length === 1 ? targetOrders[0] : undefined);
        if (!order) return null;
        const saved = saveAiProposal(db, order, payload);
        writeAuditLog(db, {
          event_type: 'AI_SCHEDULE_PROPOSED',
          actor_username: auth.user.username,
          record_id: order.record_id,
          accession_number: order.accession_number,
          study_instance_uid: order.study_instance_uid,
          details: `AI proposed ${saved.proposed_date} ${saved.proposed_time} in ${saved.proposed_room} (${saved.proposed_ae_title}), confidence=${saved.confidence_score}%, thread=${saved.thread_id}`,
        });
        return saved;
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    const hydratedOrders = new Map<string, RadiologyOrderWithContext>();
    const ids = Array.from(new Set(savedRows.map((r) => r.record_id)));
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(',');
      const rows = db
        .prepare(
          `${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id IN (${placeholders})`
        )
        .all(...ids) as Parameters<typeof hydrateOrderRow>[0][];
      for (const r of rows) {
        const h = hydrateOrderRow(r);
        hydratedOrders.set(h.record_id, h);
      }
    }

    const proposals: AiScheduleProposal[] = savedRows.map((row) =>
      hydrateAiProposalRow(row, hydratedOrders.get(row.record_id))
    );

    return NextResponse.json({
      proposals,
      agentHealth: await getAgentHealth(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to generate AI schedule proposal',
      },
      { status: 500 }
    );
  }
}
