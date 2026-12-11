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
  };

  const db = getDb();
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
