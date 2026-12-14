import { NextRequest, NextResponse } from 'next/server';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import type { PacsTier, RadiologyOrder } from '@/lib/types';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      event?: string;
      tier?: string;
      orthancStudyId?: string;
      accessionNumber?: string;
      studyInstanceUID?: string;
      patientId?: string;
      modality?: string;
      instanceCount?: number;
    };

    const event = body.event || 'STABLE_STUDY';
    const rawTier = (body.tier || 'ACTIVE').toUpperCase();
    const targetTier: PacsTier =
      rawTier === 'ARCHIVE' ? 'ARCHIVE' : 'ACTIVE';
    const accession = body.accessionNumber?.trim() || null;
    const studyUid = body.studyInstanceUID?.trim() || null;
    const instanceCount = Number(body.instanceCount) || 0;

    const db = getDb();
    let order: RadiologyOrder | undefined;

    if (accession) {
      order = db
        .prepare(
          'SELECT * FROM radiology_orders WHERE accession_number = ? LIMIT 1'
        )
        .get(accession) as RadiologyOrder | undefined;
    }
    if (!order && studyUid) {
      order = db
        .prepare(
          'SELECT * FROM radiology_orders WHERE study_instance_uid = ? LIMIT 1'
        )
        .get(studyUid) as RadiologyOrder | undefined;
    }

    const ts = nowIso();
    const effectiveTier: PacsTier =
      order?.pacs_tier === 'ACTIVE' && targetTier === 'ARCHIVE'
        ? 'ACTIVE'
        : targetTier;

    if (order) {
      db.prepare(`
        UPDATE radiology_orders
        SET pacs_tier = ?,
            pacs_instance_count = CASE WHEN ? > 0 THEN ? ELSE pacs_instance_count END,
            study_instance_uid = COALESCE(?, study_instance_uid),
            pacs_last_synced_at = ?,
            last_updated_date_time = ?
        WHERE record_id = ?
      `).run(
        effectiveTier,
        instanceCount,
        instanceCount,
        studyUid,
        ts,
        ts,
        order.record_id
      );
    }

    const auditId = writeAuditLog(db, {
      event_type: `ORTHANC_WEBHOOK_${event}`,
      actor_username: 'orthanc-webhook',
      record_id: order?.record_id ?? null,
      accession_number: accession ?? order?.accession_number ?? null,
      study_instance_uid: studyUid ?? order?.study_instance_uid ?? null,
      target_tier: effectiveTier,
      details: `Orthanc ${targetTier} webhook (${event}): effectiveTier=${effectiveTier}, orthancStudyId=${body.orthancStudyId ?? 'n/a'}, modality=${body.modality ?? 'n/a'}, instances=${instanceCount}, matched=${Boolean(order)}`,
    });

    return NextResponse.json({
      ok: true,
      matched: Boolean(order),
      record_id: order?.record_id ?? null,
      tier: targetTier,
      audit_log_id: auditId,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Webhook processing error' },
      { status: 400 }
    );
  }
}
