import { NextRequest, NextResponse } from 'next/server';
import {
  buildAcquireOrderPayload,
  evaluateAcquisition,
  getAcquireCheckAgentHealth,
  getPriorStudiesForPatient,
  parseDoseDlp,
  saveAcquireEvaluateRecord,
  type RawAcquireCheckRow,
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
      protocol_used?: string;
      series_count?: number | null;
      images_acquired?: number | null;
      contrast_used?: boolean | string | null;
      ctdivol_mgy?: number | string | null;
      dlp_mgycm?: number | string | null;
      dap_gycm2?: number | string | null;
      dose_text?: string | null;
      tech_notes?: string | null;
      mpps_status?: string | null;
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

    const existingAcquire = db
      .prepare('SELECT * FROM acquire_check_records WHERE record_id = ? LIMIT 1')
      .get(recordId) as RawAcquireCheckRow | undefined;

    const priorStudies = getPriorStudiesForPatient(db, order.mrn, order.record_id);

    const protocolUsed =
      body.protocol_used?.trim() ||
      existingAcquire?.recommended_protocol_id ||
      order.protocol_name ||
      undefined;

    const imagesAcquired =
      body.images_acquired !== undefined && body.images_acquired !== null
        ? Number(body.images_acquired)
        : order.tech_images_acquired !== null && order.tech_images_acquired !== undefined
          ? order.tech_images_acquired
          : order.pacs_instance_count > 0
            ? order.pacs_instance_count
            : undefined;

    const contrastUsed =
      body.contrast_used !== undefined && body.contrast_used !== null
        ? body.contrast_used
        : order.tech_contrast_used ?? undefined;

    const doseText =
      body.dose_text !== undefined && body.dose_text !== null
        ? body.dose_text
        : order.tech_dose_dlp ?? undefined;

    const dlpMgycm =
      body.dlp_mgycm !== undefined && body.dlp_mgycm !== null
        ? body.dlp_mgycm
        : parseDoseDlp(doseText) ?? undefined;

    const techNotes =
      body.tech_notes !== undefined && body.tech_notes !== null
        ? body.tech_notes
        : order.tech_notes ?? undefined;

    const mppsStatus =
      body.mpps_status?.trim() ||
      (order.sps_status ? order.sps_status.toUpperCase() : undefined);

    const requestPayload: Record<string, unknown> = {
      order: buildAcquireOrderPayload(order, patient),
      prior_studies: priorStudies,
      ...(protocolUsed ? { protocol_used: protocolUsed } : {}),
      ...(body.series_count !== undefined && body.series_count !== null
        ? { series_count: Number(body.series_count) }
        : {}),
      ...(imagesAcquired !== undefined && Number.isFinite(imagesAcquired)
        ? { images_acquired: imagesAcquired }
        : {}),
      ...(contrastUsed !== undefined ? { contrast_used: contrastUsed } : {}),
      ...(body.ctdivol_mgy !== undefined && body.ctdivol_mgy !== null
        ? { ctdivol_mgy: body.ctdivol_mgy }
        : {}),
      ...(dlpMgycm !== undefined ? { dlp_mgycm: dlpMgycm } : {}),
      ...(body.dap_gycm2 !== undefined && body.dap_gycm2 !== null
        ? { dap_gycm2: body.dap_gycm2 }
        : {}),
      ...(doseText ? { dose_text: doseText } : {}),
      ...(techNotes ? { tech_notes: techNotes } : {}),
      ...(mppsStatus ? { mpps_status: mppsStatus } : {}),
    };

    const result = await evaluateAcquisition(requestPayload);

    if (!result.ok || !result.payload) {
      const status = result.timedOut ? 504 : result.offline ? 503 : 502;
      const agentHealth = await getAcquireCheckAgentHealth();
      return NextResponse.json(
        {
          offline: result.offline,
          timedOut: result.timedOut,
          error:
            result.error ||
            'Failed to run AI Acquisition QC & Dose Check on Project 5',
          agentHealth: result.offline
            ? { ...agentHealth, online: false, error: result.error ?? null }
            : agentHealth,
        },
        { status }
      );
    }

    const acquireCheck = saveAcquireEvaluateRecord(db, order, result.payload);
    const qc = result.payload.acquisition_qc;
    const dose = result.payload.dose_stewardship;

    writeAuditLog(db, {
      event_type: 'AI_ACQUIRE_QC_EVALUATED',
      actor_username: auth.user.username,
      record_id: order.record_id,
      accession_number: order.accession_number,
      study_instance_uid: order.study_instance_uid,
      details: `AI QC=${qc?.result || 'N/A'} (images=${qc?.actual_images ?? 'n/a'}/${qc?.expected_min_images ?? 'n/a'}), repeat_requested=${Boolean(qc?.repeat_requested)}, dose_dlp=${dose?.dlp_mgycm ?? 'n/a'} mGy*cm (${dose?.percent_of_drl ?? 'n/a'}% DRL), thread=${result.payload.thread_id || 'none'}`,
    });

    if (dose?.alert) {
      writeAuditLog(db, {
        event_type: 'AI_DOSE_ALERT',
        actor_username: auth.user.username,
        record_id: order.record_id,
        accession_number: order.accession_number,
        study_instance_uid: order.study_instance_uid,
        details: `AI Dose Stewardship alert triggered: ${dose.alert_reason || dose.alert_reasons?.join('; ') || dose.summary || 'Dose threshold exceeded'} (DLP=${dose.dlp_mgycm ?? 'n/a'} mGy*cm, %DRL=${dose.percent_of_drl ?? 'n/a'}%)`,
      });
    }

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
            : 'Failed to run AI Acquisition QC & Dose Check',
      },
      { status: 500 }
    );
  }
}
