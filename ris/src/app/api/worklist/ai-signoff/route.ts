import { NextRequest, NextResponse } from 'next/server';
import {
  hydrateAcquireCheckRow,
  normalizeAcquireStatus,
  sendAcquisitionDecision,
  type RawAcquireCheckRow,
} from '@/lib/acquire-check-client';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import { getOrderWithContextById } from '@/lib/queries';
import type {
  AcquireCheckPayload,
  AcquireCheckStatus,
  RadiologyOrder,
} from '@/lib/types';

type SignoffDecision =
  | 'sign_off'
  | 'request_repeat'
  | 'approve_protocol'
  | 'escalate';

const VALID_DECISIONS: ReadonlySet<SignoffDecision> = new Set([
  'sign_off',
  'request_repeat',
  'approve_protocol',
  'escalate',
]);

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'TECHNOLOGIST', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      record_id?: string;
      decision?: SignoffDecision;
      notes?: string;
    };

    const recordId = body.record_id?.trim();
    const decision = body.decision;
    const notes = body.notes?.trim() || null;

    if (!recordId || !decision || !VALID_DECISIONS.has(decision)) {
      return NextResponse.json(
        {
          error:
            "record_id and decision ('sign_off' | 'request_repeat' | 'approve_protocol' | 'escalate') are required",
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const order = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder | undefined;

    if (!order) {
      return NextResponse.json(
        { error: `Order ${recordId} not found` },
        { status: 404 }
      );
    }

    const existing = db
      .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
      .get(recordId) as RawAcquireCheckRow | undefined;

    if (!existing) {
      return NextResponse.json(
        { error: `No AI Acquire & Check record found for ${recordId}` },
        { status: 404 }
      );
    }

    if (
      decision === 'approve_protocol' &&
      existing.radiologist_approval_required === 1 &&
      auth.user.role !== 'RADIOLOGIST' &&
      auth.user.role !== 'ADMIN'
    ) {
      return NextResponse.json(
        {
          error:
            'Forbidden: radiologist or admin role is required to approve a deviated protocol',
          role: auth.user.role,
        },
        { status: 403 }
      );
    }

    let agentDecision: Awaited<ReturnType<typeof sendAcquisitionDecision>> | null =
      null;
    if (existing.thread_id) {
      agentDecision = await sendAcquisitionDecision(existing.thread_id, {
        decision,
        actor: auth.user.username,
        actor_role: auth.user.role,
        notes,
      });

      if (!agentDecision.ok && agentDecision.statusCode === 403) {
        return NextResponse.json(
          {
            error:
              agentDecision.error ||
              'Forbidden by Acquire & Check Agent RBAC policy',
          },
          { status: 403 }
        );
      }
    }

    const ts = nowIso();
    let payload: AcquireCheckPayload;
    try {
      payload = JSON.parse(existing.payload_json) as AcquireCheckPayload;
    } catch {
      payload = {
        thread_id: existing.thread_id,
        record_id: existing.record_id,
        accession_number: existing.accession_number,
        status: existing.status,
        protocol_support: {
          recommended_protocol_id: existing.recommended_protocol_id || '',
          recommended_protocol_name: existing.recommended_protocol_name || '',
          reason: '',
          patient_adjustments: [],
          scanner_compatible: true,
          radiologist_approval_required:
            existing.radiologist_approval_required === 1,
          approval_status: existing.protocol_approval_status || 'not_required',
        },
        audit_trace: [],
      };
    }

    let nextStatus: AcquireCheckStatus = normalizeAcquireStatus(
      existing.status,
      'PROTOCOL_ONLY'
    );
    let nextApprovalStatus = existing.protocol_approval_status;
    let nextRepeatRequested = existing.repeat_requested;
    let nextSignedOffBy = existing.signed_off_by;
    let nextSignedOffAt = existing.signed_off_at;

    const agentData = agentDecision?.ok ? agentDecision.data : undefined;
    if (agentData && agentData.handoffs && typeof agentData.handoffs === 'object') {
      payload.handoffs = agentData.handoffs as AcquireCheckPayload['handoffs'];
    }
    if (agentData && Array.isArray(agentData.audit_trace)) {
      payload.audit_trace = agentData.audit_trace as AcquireCheckPayload['audit_trace'];
    } else {
      const existingTrace = Array.isArray(payload.audit_trace)
        ? payload.audit_trace
        : [];
      payload.audit_trace = [
        ...existingTrace,
        {
          timestamp: ts,
          agent: 'human_signoff',
          action: decision,
          actor: auth.user.username,
          details: `${decision} by ${auth.user.username} (${auth.user.role})${notes ? `: ${notes}` : ''}`,
        },
      ];
    }

    if (decision === 'sign_off') {
      nextStatus = 'SIGNED_OFF';
      nextRepeatRequested = 0;
      nextSignedOffBy = auth.user.username;
      nextSignedOffAt = ts;
      payload.status = 'SIGNED_OFF';
      payload.ready_for_reading = true;
      if (payload.acquisition_qc) {
        payload.acquisition_qc = {
          ...payload.acquisition_qc,
          repeat_requested: false,
        };
      }
      if (payload.handoffs?.stage3_reading) {
        payload.handoffs = {
          ...payload.handoffs,
          stage3_reading: {
            ...payload.handoffs.stage3_reading,
            ready_for_reading: true,
            hold_reason: null,
          },
        };
      }
    } else if (decision === 'request_repeat') {
      nextStatus = 'REPEAT_REQUESTED';
      nextRepeatRequested = 1;
      nextSignedOffBy = auth.user.username;
      nextSignedOffAt = ts;
      payload.status = 'REPEAT_REQUESTED';
      payload.ready_for_reading = false;
      if (payload.acquisition_qc) {
        payload.acquisition_qc = {
          ...payload.acquisition_qc,
          repeat_requested: true,
          repeat_reason:
            notes ||
            payload.acquisition_qc.repeat_reason ||
            'Repeat scan requested by reviewer',
        };
      }
      if (payload.handoffs?.stage3_reading) {
        payload.handoffs = {
          ...payload.handoffs,
          stage3_reading: {
            ...payload.handoffs.stage3_reading,
            ready_for_reading: false,
            hold_reason:
              notes || 'Repeat scan requested before releasing to reading',
          },
        };
      }
    } else if (decision === 'approve_protocol') {
      nextApprovalStatus = 'approved';
      if (agentData && typeof agentData.status === 'string') {
        nextStatus = normalizeAcquireStatus(agentData.status, nextStatus);
      }
      payload.status = nextStatus;
      payload.protocol_support = {
        ...payload.protocol_support,
        approval_status: 'approved',
        approved_by: auth.user.username,
        approved_at: ts,
      };
    } else if (decision === 'escalate') {
      nextStatus = 'ESCALATED';
      nextSignedOffBy = auth.user.username;
      nextSignedOffAt = ts;
      payload.status = 'ESCALATED';
      payload.ready_for_reading = false;
      if (payload.handoffs?.stage3_reading) {
        payload.handoffs = {
          ...payload.handoffs,
          stage3_reading: {
            ...payload.handoffs.stage3_reading,
            ready_for_reading: false,
            hold_reason: notes || 'Escalated for physics/radiologist review',
          },
        };
      }
    }

    payload.decision_record = {
      decision,
      actor: auth.user.username,
      actor_role: auth.user.role,
      notes,
      decided_at: ts,
    };

    const payloadJson = JSON.stringify(payload);

    db.transaction(() => {
      db.prepare(
        `UPDATE acquire_check_records
         SET status = ?,
             protocol_approval_status = ?,
             repeat_requested = ?,
             payload_json = ?,
             signed_off_by = ?,
             signed_off_at = ?,
             updated_at = ?
         WHERE record_id = ?`
      ).run(
        nextStatus,
        nextApprovalStatus,
        nextRepeatRequested,
        payloadJson,
        nextSignedOffBy,
        nextSignedOffAt,
        ts,
        recordId
      );

      if (decision === 'request_repeat' && order.order_status === 'Completed') {
        db.prepare(
          `UPDATE radiology_orders
           SET order_status = 'In Progress',
               sps_status = 'STARTED',
               last_updated_date_time = ?
           WHERE record_id = ?`
        ).run(ts, recordId);
      }
    })();

    const eventTypeMap: Record<SignoffDecision, string> = {
      sign_off: 'AI_QC_SIGNED_OFF',
      request_repeat: 'AI_REPEAT_REQUESTED',
      approve_protocol: 'AI_PROTOCOL_APPROVED',
      escalate: 'AI_ACQUIRE_ESCALATED',
    };

    writeAuditLog(db, {
      event_type: eventTypeMap[decision],
      actor_username: auth.user.username,
      record_id: order.record_id,
      accession_number: order.accession_number,
      study_instance_uid: order.study_instance_uid,
      details: `Acquire & Check decision '${decision}' by ${auth.user.username} (${auth.user.role})${notes ? ` — ${notes}` : ''}`,
    });

    const updatedRow = db
      .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
      .get(recordId) as RawAcquireCheckRow;
    const acquireCheck = hydrateAcquireCheckRow(updatedRow);
    const baseOrder = getOrderWithContextById(recordId);
    const hydratedOrder = baseOrder
      ? { ...baseOrder, acquire_check: acquireCheck }
      : null;

    return NextResponse.json({
      acquireCheck,
      order: hydratedOrder,
      agentDecision,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to process Acquire & Check sign-off decision',
      },
      { status: 500 }
    );
  }
}
