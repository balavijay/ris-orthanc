import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, SESSION_COOKIE_NAME } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (user) {
    const db = getDb();
    writeAuditLog(db, {
      event_type: 'USER_LOGOUT',
      actor_username: user.username,
      details: `Signed out (${user.role})`,
    });
  }

  const isHttps =
    req.nextUrl.protocol === 'https:' ||
    req.headers.get('x-forwarded-proto') === 'https';

  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttps,
    maxAge: 0,
  });
  return res;
}
