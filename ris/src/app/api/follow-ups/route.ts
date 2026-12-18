import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getDb } from '@/lib/db';
import {
  computeFollowUpKpis,
  getFollowUpAgentHealth,
  listFollowUpCases,
} from '@/lib/follow-up-client';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, [
    'ADMIN',
    'SCHEDULING_COORDINATOR',
    'RADIOLOGIST',
    'DOCTOR',
  ]);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const band = searchParams.get('band')?.trim() || undefined;
  const status = searchParams.get('status')?.trim() || undefined;
  const overdueParam = searchParams.get('overdue')?.trim().toLowerCase();
  const overdue = overdueParam === 'true' || overdueParam === '1';
  const search = searchParams.get('search')?.trim() || undefined;

  const db = getDb();
  const cases = listFollowUpCases(db, { band, status, overdue, search });
  const kpis = computeFollowUpKpis(db);
  const health = await getFollowUpAgentHealth();

  return NextResponse.json({
    cases,
    health,
    kpis,
  });
}
