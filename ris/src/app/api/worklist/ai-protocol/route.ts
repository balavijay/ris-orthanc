import { NextRequest, NextResponse } from 'next/server';
import {
  buildAcquireOrderPayload,
  getAcquireCheckAgentHealth,
  getPriorStudiesForPatient,
  recommendProtocol,
  saveProtocolRecord,
} from '@/lib/acquire-check-client';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import type { Patient, RadiologyOrder } from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'TECHNOLOGIST', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      record_id?: string;
      station_ae?: string;
    };

    const recordId = body.record_id?.trim();
    if (!recordId) {
      return NextResponse.json(
        { error: 'record_id is required' },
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

    const patient = db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(order.mrn) as Patient | undefined;

    const priorStudies = getPriorStudiesForPatient(db, order.mrn, order.record_id);
    const stationAe = body.station_ae?.trim() || order.scheduled_station_ae_title || undefined;

    const result = await recommendProtocol({
      order: buildAcquireOrderPayload(order, patient),
      prior_studies: priorStudies,
      ...(stationAe ? { station_ae: stationAe } : {}),
    });

    if (!result.ok || !result.payload) {
      const status = result.timedOut ? 504 : result.offline ? 503 : 502;
      const agentHealth = await getAcquireCheckAgentHealth();
      return NextResponse.json(
        {
          offline: result.offline,
          timedOut: result.timedOut,
          error:
            result.error ||
            'Failed to obtain AI protocol recommendation from Project 5',
          agentHealth: result.offline
            ? { ...agentHealth, online: false, error: result.error ?? null }
            : agentHealth,
        },
        { status }
      );
    }

    const acquireCheck = saveProtocolRecord(db, order, result.payload);
    const proto = result.payload.protocol_support;

    writeAuditLog(db, {
      event_type: 'AI_PROTOCOL_RECOMMENDED',
      actor_username: auth.user.username,
      record_id: order.record_id,
      accession_number: order.accession_number,
      study_instance_uid: order.study_instance_uid,
      details: `AI recommended protocol ${proto?.recommended_protocol_id || 'unknown'} (${proto?.recommended_protocol_name || ''}); radiologist_approval_required=${Boolean(proto?.radiologist_approval_required)}; llm_mode=${result.payload.llm_mode || 'unknown'}`,
    });

    return NextResponse.json({
      acquireCheck,
      agentHealth: await getAcquireCheckAgentHealth(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to generate AI protocol recommendation',
      },
      { status: 500 }
    );
  }
}
