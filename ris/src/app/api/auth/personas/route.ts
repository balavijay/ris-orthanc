import { NextResponse } from 'next/server';
import { verifyPassword } from '@/lib/auth';
import { getDb } from '@/lib/db';
import type { User, UserRole } from '@/lib/types';

export const dynamic = 'force-dynamic';

const DEFAULT_PASS_BY_ROLE: Record<UserRole, string> = {
  RADIOLOGIST: 'Radio@123',
  DOCTOR: 'Doctor@123',
  TECHNOLOGIST: 'Tech@123',
  ADMIN: 'Admin@123',
  SCHEDULING_COORDINATOR: 'Sched@123',
};

const KNOWN_DEMO_PASSWORDS = [
  'Radio@123',
  'Doctor@123',
  'Tech@123',
  'Admin@123',
  'Sched@123',
];

function cleanText(val: string | null | undefined): string {
  return (val || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

async function resolveDemoPassword(
  hash: string,
  role: UserRole
): Promise<string | null> {
  const preferred = DEFAULT_PASS_BY_ROLE[role];
  const candidates = preferred
    ? [preferred, ...KNOWN_DEMO_PASSWORDS.filter((p) => p !== preferred)]
    : KNOWN_DEMO_PASSWORDS;

  for (const candidate of candidates) {
    if (await verifyPassword(candidate, hash)) {
      return candidate;
    }
  }
  return null;
}

export async function GET() {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, username, password_hash, full_name, role, provider_or_tech_id, department FROM users ORDER BY id ASC'
    )
    .all() as Array<
    Pick<
      User,
      | 'id'
      | 'username'
      | 'password_hash'
      | 'full_name'
      | 'role'
      | 'provider_or_tech_id'
      | 'department'
    >
  >;

  const users = await Promise.all(
    rows.map(async (u) => ({
      id: u.id,
      username: u.username,
      full_name: cleanText(u.full_name) || u.username,
      role: u.role,
      provider_or_tech_id: cleanText(u.provider_or_tech_id) || null,
      department: cleanText(u.department) || null,
      demo_password: await resolveDemoPassword(u.password_hash, u.role),
    }))
  );

  return NextResponse.json(
    { users },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
