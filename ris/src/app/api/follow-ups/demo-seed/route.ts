import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { computeFollowUpKpis, listFollowUpCases } from '@/lib/follow-up-client';
import { seedFollowUpDemoData } from '../../../../../scripts/seed-followup-demo';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
    'RADIOLOGIST',
    'DOCTOR',
  ]);
  if ('response' in auth) return auth.response;

  try {
    const db = getDb();
    const seeded = seedFollowUpDemoData(db, auth.user.username);
    return NextResponse.json({
      seeded,
      cases: listFollowUpCases(db),
      kpis: computeFollowUpKpis(db),
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to seed demo follow-up cases',
      },
      { status: 500 }
    );
  }
}
