import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { getAllPacsHealth } from '@/lib/pacs-client';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const health = await getAllPacsHealth();
  return NextResponse.json(health);
}
