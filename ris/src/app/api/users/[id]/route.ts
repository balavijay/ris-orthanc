import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import type { PublicUser, User, UserRole } from '@/lib/types';

const VALID_ROLES: UserRole[] = [
  'ADMIN',
  'DOCTOR',
  'TECHNOLOGIST',
  'RADIOLOGIST',
  'SCHEDULING_COORDINATOR',
];

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN']);
  if ('response' in auth) return auth.response;

  const { id } = await context.params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ error: 'Invalid user ID' }, { status: 400 });
  }

  try {
    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
      .get(userId) as User | undefined;

    if (!existing) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const body = (await req.json()) as {
      username?: string;
      full_name?: string;
      role?: UserRole;
      provider_or_tech_id?: string | null;
      department?: string | null;
      password?: string;
    };

    const nextUsername =
      body.username !== undefined ? body.username.trim() : existing.username;
    const nextFullName =
      body.full_name !== undefined ? body.full_name.trim() : existing.full_name;
    const nextRole =
      body.role !== undefined ? body.role : existing.role;
    const nextStaffId =
      body.provider_or_tech_id !== undefined
        ? body.provider_or_tech_id?.trim() || null
        : existing.provider_or_tech_id;
    const nextDepartment =
      body.department !== undefined
        ? body.department?.trim() || null
        : existing.department;

    if (!nextUsername) {
      return NextResponse.json(
        { error: 'Username cannot be empty' },
        { status: 400 }
      );
    }
    if (!nextFullName) {
      return NextResponse.json(
        { error: 'Full Name cannot be empty' },
        { status: 400 }
      );
    }
    if (!VALID_ROLES.includes(nextRole)) {
      return NextResponse.json(
        { error: `Invalid role. Must be one of: ${VALID_ROLES.join(', ')}` },
        { status: 400 }
      );
    }

    if (nextUsername !== existing.username) {
      const dup = db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ? LIMIT 1')
        .get(nextUsername, userId);
      if (dup) {
        return NextResponse.json(
          { error: `Username "${nextUsername}" already exists` },
          { status: 409 }
        );
      }
    }

    if (existing.role === 'ADMIN' && nextRole !== 'ADMIN') {
      const otherAdmins = db
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND id != ?")
        .get(userId) as { cnt: number };
      if ((otherAdmins?.cnt ?? 0) === 0) {
        return NextResponse.json(
          { error: 'Cannot remove the last remaining ADMIN account' },
          { status: 400 }
        );
      }
    }

    const rawPassword = typeof body.password === 'string' ? body.password : '';
    const passwordChanged = rawPassword.trim().length > 0;
    const nextPasswordHash = passwordChanged
      ? await hashPassword(rawPassword)
      : existing.password_hash;

    db.prepare(`
      UPDATE users
      SET username = ?,
          password_hash = ?,
          full_name = ?,
          role = ?,
          provider_or_tech_id = ?,
          department = ?
      WHERE id = ?
    `).run(
      nextUsername,
      nextPasswordHash,
      nextFullName,
      nextRole,
      nextStaffId,
      nextDepartment,
      userId
    );

    const updated = db
      .prepare(
        'SELECT id, username, full_name, role, provider_or_tech_id, department, created_at FROM users WHERE id = ?'
      )
      .get(userId) as PublicUser;

    const changedFields: string[] = [];
    if (nextUsername !== existing.username) changedFields.push('username');
    if (nextFullName !== existing.full_name) changedFields.push('full_name');
    if (nextRole !== existing.role) changedFields.push(`role(${existing.role}->${nextRole})`);
    if (nextStaffId !== existing.provider_or_tech_id) changedFields.push('provider_or_tech_id');
    if (nextDepartment !== existing.department) changedFields.push('department');
    if (passwordChanged) changedFields.push('password_reset');

    writeAuditLog(db, {
      event_type: 'USER_UPDATED',
      actor_username: auth.user.username,
      details: `Updated user #${userId} (${updated.username}): ${
        changedFields.length > 0 ? changedFields.join(', ') : 'no changes'
      }`,
    });

    return NextResponse.json({ user: { ...updated } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to update user' },
      { status: 500 }
    );
  }
}
