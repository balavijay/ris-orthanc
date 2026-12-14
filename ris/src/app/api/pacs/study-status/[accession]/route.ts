import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { queryStudyOnBothTiers } from '@/lib/pacs-client';
import type { PacsStudyStatus, PacsTier, RadiologyOrder } from '@/lib/types';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ accession: string }> }
) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { accession } = await context.params;
  const decodedAccession = decodeURIComponent(accession);
  const db = getDb();
  const order = db
    .prepare('SELECT * FROM radiology_orders WHERE accession_number = ? LIMIT 1')
    .get(decodedAccession) as RadiologyOrder | undefined;

  const live = await queryStudyOnBothTiers(
    decodedAccession,
    order?.study_instance_uid,
    order?.mrn
  );

  const payload: PacsStudyStatus = {
    accession: decodedAccession,
    record_id: order?.record_id ?? null,
    study_instance_uid: order?.study_instance_uid ?? null,
    ris_pacs_tier: (order?.pacs_tier ?? 'NONE') as PacsTier,
    ris_instance_count: order?.pacs_instance_count ?? 0,
    active: {
      online: live.active.online,
      available: live.active.available,
      orthancStudyId: live.active.orthancStudyId,
      instanceCount: live.active.instanceCount,
      viewerUrls: live.active.viewerUrls,
      error: live.active.error,
    },
    archive: {
      online: live.archive.online,
      available: live.archive.available,
      orthancStudyId: live.archive.orthancStudyId,
      instanceCount: live.archive.instanceCount,
      viewerUrls: live.archive.viewerUrls,
      error: live.archive.error,
    },
  };

  return NextResponse.json(payload);
}
