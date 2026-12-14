import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { deleteOrderFromActiveMwl } from '@/lib/pacs-client';
import { getOrderWithContextById } from '@/lib/queries';
import { updateExamExecution } from '../../../../../scripts/crud-operations';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ recordId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'TECHNOLOGIST']);
  if ('response' in auth) return auth.response;

  const { recordId } = await context.params;
  const body = (await req.json()) as {
    action?: 'START' | 'COMPLETE' | 'SCREENING_ONLY';
    technologist_id?: string;
    allergy_status?: string;
    contrast_reaction_history?: string;
    pregnancy_screening_status?: string;
    accessibility_needs?: string;
    transport_mode?: string;
    tech_images_acquired?: number | null;
    tech_contrast_used?: string | null;
    tech_dose_dlp?: string | null;
    tech_notes?: string | null;
  };

  const db = getDb();
  if (body.action === 'START') {
    const existing = db
      .prepare('SELECT order_status FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as { order_status: string } | undefined;
    if (!existing) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }
    if (
      existing.order_status !== 'Scheduled' &&
      existing.order_status !== 'Arrived' &&
      existing.order_status !== 'In Progress'
    ) {
      return NextResponse.json(
        {
          error: `Cannot start exam from status '${existing.order_status}' (must be Scheduled or Arrived)`,
        },
        { status: 400 }
      );
    }
  }

  const updated = updateExamExecution(
    recordId,
    {
      action: body.action || 'SCREENING_ONLY',
      technologist_id:
        body.technologist_id || auth.user.provider_or_tech_id || 'TECH-802',
      allergy_status: body.allergy_status,
      contrast_reaction_history: body.contrast_reaction_history,
      pregnancy_screening_status: body.pregnancy_screening_status,
      accessibility_needs: body.accessibility_needs,
      transport_mode: body.transport_mode,
      tech_images_acquired:
        body.tech_images_acquired !== undefined &&
        body.tech_images_acquired !== null
          ? Number(body.tech_images_acquired)
          : undefined,
      tech_contrast_used: body.tech_contrast_used,
      tech_dose_dlp: body.tech_dose_dlp,
      tech_notes: body.tech_notes,
      actor_username: auth.user.username,
    },
    db
  );

  if (!updated) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  let mwlSync = null;
  if (body.action === 'COMPLETE') {
    mwlSync = await deleteOrderFromActiveMwl(updated.accession_number);
  }

  return NextResponse.json({
    order: getOrderWithContextById(recordId),
    mwlSync,
  });
}
