import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import {
  extractAndStoreFollowUp,
  getFollowUpAgentHealth,
} from '@/lib/follow-up-client';
import type { FollowUpSignalOverrides } from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
    'RADIOLOGIST',
    'DOCTOR',
  ]);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      report_id?: string;
      signal_overrides?: FollowUpSignalOverrides;
    };

    const reportId = body.report_id?.trim();
    if (!reportId) {
      return NextResponse.json(
        { error: 'report_id is required' },
        { status: 400 }
      );
    }

    const db = getDb();
    const result = await extractAndStoreFollowUp(
      db,
      reportId,
      auth.user.username,
      body.signal_overrides
    );

    if (!result.ok) {
      if (result.offline) {
        return NextResponse.json(
          {
            offline: true,
            error:
              result.error ||
              'Follow-Up & Close Agent (:8092) is offline. Start Project 6 to extract follow-up recommendations.',
            health: await getFollowUpAgentHealth(),
          },
          { status: 503 }
        );
      }
      const status = result.timedOut
        ? 504
        : /not found/i.test(result.error || '')
          ? 404
          : 502;
      return NextResponse.json(
        { error: result.error || 'Extraction failed' },
        { status }
      );
    }

    return NextResponse.json({
      action: result.action,
      case: result.case ?? null,
      linked_case_id: result.linked_case_id ?? null,
      payload: result.payload ?? null,
      health: await getFollowUpAgentHealth(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to extract follow-up recommendation',
      },
      { status: 500 }
    );
  }
}
