import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from './db';
import type { PublicUser, SessionUser, UserRole } from './types';

export const SESSION_COOKIE_NAME = 'ris_session';

function getJwtSecret(): Uint8Array {
  const secret =
    process.env.JWT_SECRET?.trim() ||
    'ris-orthanc-dev-secret-change-in-production-32chars';
  return new TextEncoder().encode(secret);
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(
  plain: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export async function signSessionToken(user: PublicUser): Promise<string> {
  return new SignJWT({
    sub: String(user.id),
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    provider_or_tech_id: user.provider_or_tech_id,
    department: user.department,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(getJwtSecret());
}

export async function verifySessionToken(
  token: string
): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    const id = Number(payload.sub);
    if (!Number.isFinite(id) || typeof payload.username !== 'string') {
      return null;
    }
    return {
      id,
      username: payload.username,
      full_name:
        typeof payload.full_name === 'string'
          ? payload.full_name
          : payload.username,
      role: payload.role as UserRole,
      provider_or_tech_id:
        typeof payload.provider_or_tech_id === 'string'
          ? payload.provider_or_tech_id
          : null,
      department:
        typeof payload.department === 'string' ? payload.department : null,
    };
  } catch {
    return null;
  }
}

export async function getSessionUser(
  req?: NextRequest
): Promise<SessionUser | null> {
  let token: string | undefined;
  if (req) {
    token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  }
  if (!token) return null;

  const claims = await verifySessionToken(token);
  if (!claims) return null;

  const db = getDb();
  const row = db
    .prepare(
      'SELECT id, username, full_name, role, provider_or_tech_id, department FROM users WHERE id = ? AND username = ?'
    )
    .get(claims.id, claims.username) as SessionUser | undefined;

  return row ? { ...row } : null;
}

export async function requireAuth(
  req: NextRequest,
  allowedRoles?: UserRole[]
): Promise<{ user: SessionUser } | { response: NextResponse }> {
  const user = await getSessionUser(req);
  if (!user) {
    return {
      response: NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      ),
    };
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return {
      response: NextResponse.json(
        {
          error: `Forbidden: requires role ${allowedRoles.join(' or ')}`,
          role: user.role,
        },
        { status: 403 }
      ),
    };
  }
  return { user };
}
