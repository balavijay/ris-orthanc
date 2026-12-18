import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import {
  hydrateAiProposalRow,
  sendAgentDecision,
  type RawAiProposalRow,
} from '@/lib/order-access-client';
import { syncOrderToActiveMwl } from '@/lib/pacs-client';
import { hydrateOrderRow, ORDER_WITH_CONTEXT_SELECT } from '@/lib/queries';
import { extractFloorTag, stripFloorTag, withFloorTag } from '@/lib/room-floors';
import type { Patient, RadiologyOrder } from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'SCHEDULING_COORDINATOR']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      proposal_id?: number;
      action?: 'confirm' | 'modify' | 'reject';
      date?: string;
      time?: string;
      room?: string;
      ae_title?: string;
      notes?: string;
    };

    const proposalId = Number(body.proposal_id);
    const action = body.action;

    if (
      !Number.isFinite(proposalId) ||
      proposalId <= 0 ||
      !action ||
      !['confirm', 'modify', 'reject'].includes(action)
    ) {
      return NextResponse.json(
        {
          error:
            "proposal_id and action ('confirm' | 'modify' | 'reject') are required",
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const proposal = db
      .prepare('SELECT * FROM ai_schedule_proposals WHERE id = ? LIMIT 1')
      .get(proposalId) as RawAiProposalRow | undefined;

    if (!proposal) {
      return NextResponse.json(
        { error: `AI proposal ${proposalId} not found` },
        { status: 404 }
      );
    }

    if (proposal.status !== 'PENDING_CONFIRMATION') {
      return NextResponse.json(
        {
          error: `AI proposal ${proposalId} is already ${proposal.status}`,
        },
        { status: 409 }
      );
    }

    const existingOrder = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(proposal.record_id) as RadiologyOrder | undefined;

    if (!existingOrder) {
      return NextResponse.json(
        { error: `Order ${proposal.record_id} not found` },
        { status: 404 }
      );
    }

    const ts = nowIso();
    const notes = body.notes?.trim() || null;

    if (action === 'reject') {
      db.prepare(
        `UPDATE ai_schedule_proposals
         SET status = 'REJECTED',
             reviewed_by = ?,
             reviewed_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(auth.user.username, ts, ts, proposalId);

      const agentDecision = await sendAgentDecision(proposal.thread_id, {
        decision: 'reject',
        actor: auth.user.username,
        notes,
      });

      writeAuditLog(db, {
        event_type: 'AI_SCHEDULE_REJECTED',
        actor_username: auth.user.username,
        record_id: existingOrder.record_id,
        accession_number: existingOrder.accession_number,
        study_instance_uid: existingOrder.study_instance_uid,
        details: `Rejected AI schedule proposal #${proposalId} (${proposal.proposed_date} ${proposal.proposed_time} ${proposal.proposed_room})${notes ? ` — ${notes}` : ''}`,
      });

      const updatedProposal = db
        .prepare('SELECT * FROM ai_schedule_proposals WHERE id = ? LIMIT 1')
        .get(proposalId) as RawAiProposalRow;
      const hydratedOrder = hydrateOrderRow(
        db
          .prepare(`${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id = ? LIMIT 1`)
          .get(existingOrder.record_id) as Parameters<typeof hydrateOrderRow>[0]
      );

      return NextResponse.json({
        proposal: hydrateAiProposalRow(updatedProposal, hydratedOrder),
        agentDecision,
      });
    }

    // confirm or modify
    const finalDate =
      action === 'modify' && body.date?.trim()
        ? body.date.trim()
        : proposal.proposed_date;
    const finalTimeRaw =
      action === 'modify' && body.time?.trim()
        ? body.time.trim()
        : proposal.proposed_time;
    const rawRoom =
      action === 'modify' && body.room?.trim()
        ? body.room.trim()
        : proposal.proposed_room;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(finalDate) || !/^\d{2}:\d{2}/.test(finalTimeRaw)) {
      return NextResponse.json(
        { error: 'date must be YYYY-MM-DD and time must be HH:MM' },
        { status: 400 }
      );
    }

    const hhmm = finalTimeRaw.slice(0, 5);
    const finalRoom = withFloorTag(rawRoom);
    const baseRoom = stripFloorTag(rawRoom);
    const finalFloor = extractFloorTag(finalRoom) || '1st floor';
    const finalAe =
      (action === 'modify' && body.ae_title?.trim()) ||
      proposal.proposed_ae_title ||
      existingOrder.scheduled_station_ae_title ||
      `DAL_${existingOrder.modality}_01`;

    const scheduledDateTime = `${finalDate}T${hhmm}:00`;
    const slotPrefix = `${finalDate}T${hhmm}`;

    const conflict = db
      .prepare(
        `SELECT record_id, accession_number
         FROM radiology_orders
         WHERE record_id != ?
           AND order_status != 'Cancelled'
           AND substr(scheduled_date_time, 1, 16) = ?
           AND (scheduled_location = ? OR scheduled_location = ? OR scheduled_station_ae_title = ?)
         LIMIT 1`
      )
      .get(existingOrder.record_id, slotPrefix, finalRoom, baseRoom, finalAe) as
      | { record_id: string; accession_number: string }
      | undefined;

    if (conflict) {
      return NextResponse.json(
        {
          error: `Time slot conflict: ${finalRoom} (${finalAe}) is already booked at ${hhmm} on ${finalDate} (${conflict.accession_number})`,
        },
        { status: 409 }
      );
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE radiology_orders
         SET scheduled_date_time = ?,
             scheduled_location = ?,
             scheduled_station_ae_title = ?,
             order_status = 'Scheduled',
             sps_status = 'SCHEDULED',
             last_updated_date_time = ?
         WHERE record_id = ?`
      ).run(scheduledDateTime, finalRoom, finalAe, ts, existingOrder.record_id);

      db.prepare(
        `UPDATE ai_schedule_proposals
         SET status = 'CONFIRMED',
             proposed_date = ?,
             proposed_time = ?,
             proposed_room = ?,
             proposed_ae_title = ?,
             proposed_floor = ?,
             reviewed_by = ?,
             reviewed_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        finalDate,
        hhmm,
        finalRoom,
        finalAe,
        finalFloor,
        auth.user.username,
        ts,
        ts,
        proposalId
      );

      db.prepare(
        `UPDATE follow_up_cases
         SET due_date = COALESCE(due_date, ?),
             status = CASE WHEN status IN ('open', 'escalated') THEN 'scheduled' ELSE status END,
             updated_at = ?
         WHERE follow_up_order_id = ?`
      ).run(finalDate, ts, existingOrder.record_id);
    })();

    const agentDecision = await sendAgentDecision(proposal.thread_id, {
      decision: action,
      actor: auth.user.username,
      modified_slot:
        action === 'modify'
          ? {
              date: finalDate,
              time: hhmm,
              room: finalRoom,
              ae_title: finalAe,
            }
          : null,
      notes,
    });

    const updatedOrder = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(existingOrder.record_id) as RadiologyOrder;
    const patient = db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(updatedOrder.mrn) as Patient;

    writeAuditLog(db, {
      event_type: 'AI_SCHEDULE_CONFIRMED',
      actor_username: auth.user.username,
      record_id: updatedOrder.record_id,
      accession_number: updatedOrder.accession_number,
      study_instance_uid: updatedOrder.study_instance_uid,
      details: `${action === 'modify' ? 'Modified & confirmed' : 'Confirmed'} AI schedule proposal #${proposalId} -> ${scheduledDateTime} in ${finalRoom} (${finalAe})${notes ? ` — ${notes}` : ''}`,
    });

    writeAuditLog(db, {
      event_type: 'ORDER_SCHEDULED',
      actor_username: auth.user.username,
      record_id: updatedOrder.record_id,
      accession_number: updatedOrder.accession_number,
      study_instance_uid: updatedOrder.study_instance_uid,
      details: `Scheduled ${updatedOrder.accession_number} at ${scheduledDateTime} in ${finalRoom} (${finalAe})`,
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

    const hydratedOrder = hydrateOrderRow(
      db
        .prepare(`${ORDER_WITH_CONTEXT_SELECT} WHERE o.record_id = ? LIMIT 1`)
        .get(updatedOrder.record_id) as Parameters<typeof hydrateOrderRow>[0]
    );
    const updatedProposal = db
      .prepare('SELECT * FROM ai_schedule_proposals WHERE id = ? LIMIT 1')
      .get(proposalId) as RawAiProposalRow;

    return NextResponse.json({
      order: hydratedOrder,
      proposal: hydrateAiProposalRow(updatedProposal, hydratedOrder),
      mwlSync,
      hl7,
      agentDecision,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to process AI schedule decision',
      },
      { status: 500 }
    );
  }
}
