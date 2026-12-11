import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  getViewerUrls,
  PacsOfflineError,
  PacsTransferError,
  verifiedMoveStudy,
} from '@/lib/pacs-client';
import { getOrderWithContextById } from '@/lib/queries';
import type { RadiologyOrder } from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN', 'RADIOLOGIST']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      record_id?: string;
      accession_number?: string;
      target_tier?: 'ACTIVE' | 'ARCHIVE';
    };

    const targetTier = body.target_tier;
    if (targetTier !== 'ACTIVE' && targetTier !== 'ARCHIVE') {
      return NextResponse.json(
        { error: 'target_tier must be ACTIVE or ARCHIVE' },
        { status: 400 }
      );
    }

    const db = getDb();
    let order: RadiologyOrder | undefined;
    if (body.record_id) {
      order = db
        .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
        .get(body.record_id.trim()) as RadiologyOrder | undefined;
    } else if (body.accession_number) {
      order = db
        .prepare(
          'SELECT * FROM radiology_orders WHERE accession_number = ? LIMIT 1'
        )
        .get(body.accession_number.trim()) as RadiologyOrder | undefined;
    } else {
      return NextResponse.json(
        { error: 'record_id or accession_number is required' },
        { status: 400 }
      );
    }

    if (!order) {
      return NextResponse.json(
        { error: 'Matching radiology order not found' },
        { status: 404 }
      );
    }

    if (order.pacs_tier === 'NONE') {
      return NextResponse.json(
        {
          error: `Order ${order.accession_number} has pacs_tier=NONE (no DICOM study stored yet).`,
        },
        { status: 400 }
      );
    }

    if (order.pacs_tier === targetTier) {
      return NextResponse.json(
        {
          error: `Order ${order.accession_number} is already in ${targetTier} tier.`,
        },
        { status: 400 }
      );
    }

    const sourceTier = order.pacs_tier as 'ACTIVE' | 'ARCHIVE';
    const transfer = await verifiedMoveStudy({
      accessionNumber: order.accession_number,
      studyInstanceUid: order.study_instance_uid,
      sourceTier,
      targetTier,
    });

    const ts = nowIso();
    db.prepare(`
      UPDATE radiology_orders
      SET pacs_tier = ?,
          pacs_instance_count = ?,
          pacs_last_synced_at = ?,
          last_updated_date_time = ?
      WHERE record_id = ?
    `).run(
      targetTier,
      transfer.destInstanceCount,
      ts,
      ts,
      order.record_id
    );

    writeAuditLog(db, {
      event_type: 'PACS_VERIFIED_MOVE',
      actor_username: auth.user.username,
      record_id: order.record_id,
      accession_number: order.accession_number,
      study_instance_uid: transfer.studyInstanceUid || order.study_instance_uid,
      source_tier: sourceTier,
      target_tier: targetTier,
      details: `Verified Move ${sourceTier} -> ${targetTier}: verified ${transfer.destInstanceCount}/${transfer.sourceInstanceCount} instances (sourceStudy=${transfer.sourceStudyId}, destStudy=${transfer.destStudyId}), deleted from ${sourceTier}.`,
    });

    const updatedOrder = getOrderWithContextById(order.record_id);
    return NextResponse.json({
      ok: true,
      order: updatedOrder,
      transfer,
      viewer_urls: getViewerUrls(
        targetTier,
        transfer.studyInstanceUid || order.study_instance_uid,
        transfer.destStudyId
      ),
    });
  } catch (err) {
    if (err instanceof PacsOfflineError) {
      return NextResponse.json(
        { error: err.message, code: 'PACS_OFFLINE' },
        { status: 503 }
      );
    }
    if (err instanceof PacsTransferError) {
      return NextResponse.json(
        { error: err.message, code: 'PACS_TRANSFER_ERROR' },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Transfer failed' },
      { status: 500 }
    );
  }
}
