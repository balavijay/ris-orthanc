import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import type { PublicUser, UserRole } from '@/lib/types';

const VALID_ROLES: UserRole[] = [
  'ADMIN',
  'DOCTOR',
  'TECHNOLOGIST',
  'RADIOLOGIST',
  'SCHEDULING_COORDINATOR',
];

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN']);
  if ('response' in auth) return auth.response;

  const db = getDb();
  const users = db
    .prepare(
      'SELECT id, username, full_name, role, provider_or_tech_id, department, created_at FROM users ORDER BY created_at DESC, id DESC'
    )
    .all() as PublicUser[];

  return NextResponse.json({ users: users.map((u) => ({ ...u })) });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      username?: string;
      password?: string;
      full_name?: string;
      role?: UserRole;
      provider_or_tech_id?: string;
      department?: string;
    };

    const username = body.username?.trim();
    const password = body.password ?? '';
    const fullName = body.full_name?.trim();
    const role = body.role;

    if (!username || !password || !fullName || !role) {
      return NextResponse.json(
        { error: 'username, password, full_name, and role are required' },
        { status: 400 }
      );
    }

    if (!VALID_ROLES.includes(role)) {
      return NextResponse.json(
        { error: `Invalid role. Must be one of: ${VALID_ROLES.join(', ')}` },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT id FROM users WHERE username = ?')
      .get(username);
    if (existing) {
      return NextResponse.json(
        { error: `Username "${username}" already exists` },
        { status: 409 }
      );
    }

    const passwordHash = await hashPassword(password);
    const createdAt = nowIso();
    const info = db
      .prepare(`
        INSERT INTO users (
          username, password_hash, full_name, role, provider_or_tech_id, department, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        username,
        passwordHash,
        fullName,
        role,
        body.provider_or_tech_id?.trim() || null,
        body.department?.trim() || null,
        createdAt
      );

    const user = db
      .prepare(
        'SELECT id, username, full_name, role, provider_or_tech_id, department, created_at FROM users WHERE id = ?'
      )
      .get(Number(info.lastInsertRowid)) as PublicUser;

    writeAuditLog(db, {
      event_type: 'USER_CREATED',
      actor_username: auth.user.username,
      details: `Created user ${username} (${role})`,
    });

    return NextResponse.json({ user: { ...user } }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to create user' },
      { status: 500 }
    );
  }
}
