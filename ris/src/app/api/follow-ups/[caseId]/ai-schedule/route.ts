import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import {
  executePlanNextVisitHandoff,
  getFollowUpCaseById,
} from '@/lib/follow-up-client';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ caseId: string }> }
) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
    'RADIOLOGIST',
    'DOCTOR',
  ]);
  if ('response' in auth) return auth.response;

  try {
    const { caseId } = await context.params;
    const db = getDb();
    const existing = getFollowUpCaseById(db, caseId);

    if (!existing) {
      return NextResponse.json(
        { error: `Follow-up case ${caseId} not found` },
        { status: 404 }
      );
    }

    if (
      existing.final_outcome !== 'Plan next visit' &&
      existing.status !== 'scheduled' &&
      !existing.follow_up_order_id
    ) {
      return NextResponse.json(
        {
          error:
            "AI follow-up scheduling requires final_outcome='Plan next visit', status='scheduled', or an existing follow_up_order_id.",
        },
        { status: 422 }
      );
    }

    const handoff = await executePlanNextVisitHandoff(
      db,
      existing,
      auth.user.username
    );
    const updatedCase = getFollowUpCaseById(db, caseId);

    if (
      !handoff.proposal_saved &&
      (handoff.project4_offline || handoff.project4_timed_out)
    ) {
      return NextResponse.json(
        {
          case: updatedCase,
          handoff,
          offline: handoff.project4_offline,
          timedOut: handoff.project4_timed_out,
          error:
            handoff.project4_error ||
            'Order & Access Agent (:8090) offline or timed out',
        },
        { status: 503 }
      );
    }

    if (!handoff.proposal_saved && handoff.project4_error) {
      return NextResponse.json(
        {
          case: updatedCase,
          handoff,
          error: handoff.project4_error,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      case: updatedCase,
      handoff,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to AI-schedule follow-up order',
      },
      { status: 500 }
    );
  }
}
