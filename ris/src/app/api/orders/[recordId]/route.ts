import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import { emitHl7Message } from '@/lib/hl7';
import {
  deleteOrderFromActiveMwl,
  getViewerUrls,
  syncOrderToActiveMwl,
} from '@/lib/pacs-client';
import { getOrderWithContextById } from '@/lib/queries';
import type {
  AuditLog,
  Encounter,
  OrderDetailResponse,
  Patient,
  RadiologyOrder,
  RadiologyReport,
} from '@/lib/types';
import {
  cancelOrDeleteOrder,
  updateOrderSchedule,
} from '../../../../../scripts/crud-operations';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ recordId: string }> }
) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { recordId } = await context.params;
  const order = getOrderWithContextById(recordId);
  if (!order) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  const db = getDb();
  const patient = db
    .prepare('SELECT * FROM patients WHERE mrn = ?')
    .get(order.mrn) as Patient;
  const encounter = db
    .prepare('SELECT * FROM encounters WHERE encounter_id = ?')
    .get(order.encounter_id) as Encounter | undefined;
  const report = db
    .prepare('SELECT * FROM radiology_reports WHERE record_id = ? LIMIT 1')
    .get(recordId) as RadiologyReport | undefined;
  const auditLogs = db
    .prepare(
      'SELECT * FROM audit_logs WHERE record_id = ? OR accession_number = ? ORDER BY id DESC LIMIT 50'
    )
    .all(recordId, order.accession_number) as AuditLog[];

  const payload: OrderDetailResponse = {
    order,
    patient: { ...patient },
    encounter: encounter ? { ...encounter } : null,
    report: report ? { ...report } : null,
    audit_logs: auditLogs.map((l) => ({ ...l })),
    viewer_urls: getViewerUrls(order.pacs_tier, order.study_instance_uid, null, {
      mrn: order.mrn,
      accessionNumber: order.accession_number,
    }),
  };

  return NextResponse.json(payload);
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ recordId: string }> }
) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'DOCTOR',
    'TECHNOLOGIST',
    'RADIOLOGIST',
  ]);
  if ('response' in auth) return auth.response;

  const { recordId } = await context.params;
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder | undefined;
  if (!existing) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  const body = (await req.json()) as Partial<RadiologyOrder>;

  // Apply schedule updates if any scheduling fields provided
  if (
    body.scheduled_date_time !== undefined ||
    body.scheduled_location !== undefined ||
    body.scheduled_station_ae_title !== undefined ||
    body.sps_status !== undefined ||
    body.protocol_name !== undefined
  ) {
    updateOrderSchedule(
      recordId,
      {
        scheduled_date_time: body.scheduled_date_time,
        scheduled_location: body.scheduled_location,
        scheduled_station_ae_title: body.scheduled_station_ae_title,
        sps_status: body.sps_status,
        protocol_name: body.protocol_name,
        actor_username: auth.user.username,
      },
      db
    );
  }

  // Apply other permitted clinical/status fields
  const extraFields: Array<keyof RadiologyOrder> = [
    'priority',
    'clinical_indication',
    'contrast_planned',
    'allergy_status',
    'contrast_reaction_history',
    'pregnancy_screening_status',
    'accessibility_needs',
    'transport_mode',
    'order_status',
    'result_status',
  ];
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const field of extraFields) {
    if (body[field] !== undefined) {
      sets.push(`${field} = ?`);
      values.push(body[field]);
    }
  }
  if (sets.length > 0) {
    sets.push('last_updated_date_time = ?');
    values.push(nowIso(), recordId);
    db.prepare(
      `UPDATE radiology_orders SET ${sets.join(', ')} WHERE record_id = ?`
    ).run(...values);

    writeAuditLog(db, {
      event_type: 'ORDER_UPDATED',
      actor_username: auth.user.username,
      record_id: recordId,
      accession_number: existing.accession_number,
      study_instance_uid: existing.study_instance_uid,
      details: `Updated fields: ${sets.filter((s) => !s.startsWith('last_updated')).map((s) => s.split(' ')[0]).join(', ')}`,
    });
  }

  const updated = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ?')
    .get(recordId) as RadiologyOrder;
  const patient = db
    .prepare('SELECT * FROM patients WHERE mrn = ?')
    .get(updated.mrn) as Patient;

  let mwlSync = null;
  if (updated.order_status === 'Cancelled') {
    mwlSync = await deleteOrderFromActiveMwl(updated.accession_number);
  } else if (
    body.scheduled_date_time !== undefined ||
    body.scheduled_station_ae_title !== undefined ||
    body.scheduled_location !== undefined ||
    body.order_status === 'Scheduled'
  ) {
    mwlSync = await syncOrderToActiveMwl(updated, patient);
  }

  return NextResponse.json({
    order: getOrderWithContextById(recordId),
    mwlSync,
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ recordId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'DOCTOR']);
  if ('response' in auth) return auth.response;

  const { recordId } = await context.params;
  const { searchParams } = new URL(req.url);
  const hardDelete = searchParams.get('hard') === 'true';

  const db = getDb();
  const result = cancelOrDeleteOrder(
    recordId,
    { hardDelete, actor_username: auth.user.username },
    db
  );

  if (!result.order) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  emitHl7Message(db, {
    type: 'ORM^O01',
    order: result.order,
    actorUsername: auth.user.username,
  });

  const mwlSync = await deleteOrderFromActiveMwl(
    result.order.accession_number
  );

  return NextResponse.json({
    deleted: result.deleted,
    cancelled: result.cancelled,
    order: result.deleted ? null : getOrderWithContextById(recordId),
    mwlSync,
  });
}
