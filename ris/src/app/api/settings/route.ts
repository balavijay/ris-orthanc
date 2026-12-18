import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import type { AppSettings } from '@/lib/types';

const DEFAULT_ORDER_ACCESS_AGENT_URL = 'http://127.0.0.1:8090';
const DEFAULT_ACQUIRE_CHECK_AGENT_URL = 'http://127.0.0.1:8091';
const DEFAULT_FOLLOW_UP_CLOSE_AGENT_URL = 'http://127.0.0.1:8092';

function readSettings(): AppSettings {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT key, value FROM app_settings WHERE key IN ('pacs_url_template', 'ai_endpoint_url', 'order_access_agent_url', 'acquire_check_agent_url', 'follow_up_close_agent_url')"
    )
    .all() as Array<{ key: string; value: string }>;

  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    pacs_url_template: map.get('pacs_url_template') ?? '',
    ai_endpoint_url: map.get('ai_endpoint_url') ?? '',
    order_access_agent_url:
      map.get('order_access_agent_url')?.trim() || DEFAULT_ORDER_ACCESS_AGENT_URL,
    acquire_check_agent_url:
      map.get('acquire_check_agent_url')?.trim() || DEFAULT_ACQUIRE_CHECK_AGENT_URL,
    follow_up_close_agent_url:
      map.get('follow_up_close_agent_url')?.trim() ||
      DEFAULT_FOLLOW_UP_CLOSE_AGENT_URL,
  };
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  return NextResponse.json(readSettings());
}

export async function PUT(req: NextRequest) {
  const auth = await requireAuth(req, ['ADMIN']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as Partial<AppSettings>;
    const db = getDb();
    const ts = nowIso();

    const upsert = db.prepare(`
      INSERT INTO app_settings (key, value, updated_by, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `);

    if (body.pacs_url_template !== undefined) {
      upsert.run(
        'pacs_url_template',
        String(body.pacs_url_template).trim(),
        auth.user.username,
        ts
      );
    }
    if (body.ai_endpoint_url !== undefined) {
      upsert.run(
        'ai_endpoint_url',
        String(body.ai_endpoint_url).trim(),
        auth.user.username,
        ts
      );
    }
    if (body.order_access_agent_url !== undefined) {
      const cleaned =
        String(body.order_access_agent_url).trim().replace(/\/+$/, '') ||
        DEFAULT_ORDER_ACCESS_AGENT_URL;
      upsert.run('order_access_agent_url', cleaned, auth.user.username, ts);
    }
    if (body.acquire_check_agent_url !== undefined) {
      const cleaned =
        String(body.acquire_check_agent_url).trim().replace(/\/+$/, '') ||
        DEFAULT_ACQUIRE_CHECK_AGENT_URL;
      upsert.run('acquire_check_agent_url', cleaned, auth.user.username, ts);
    }
    if (body.follow_up_close_agent_url !== undefined) {
      const cleaned =
        String(body.follow_up_close_agent_url).trim().replace(/\/+$/, '') ||
        DEFAULT_FOLLOW_UP_CLOSE_AGENT_URL;
      upsert.run('follow_up_close_agent_url', cleaned, auth.user.username, ts);
    }

    const updated = readSettings();

    writeAuditLog(db, {
      event_type: 'SETTINGS_UPDATED',
      actor_username: auth.user.username,
      details: `Updated integration settings (pacs_url_template=${updated.pacs_url_template ? 'configured' : 'default'}, ai_endpoint_url=${updated.ai_endpoint_url ? 'configured' : 'simulated'}, order_access_agent_url=${updated.order_access_agent_url}, acquire_check_agent_url=${updated.acquire_check_agent_url}, follow_up_close_agent_url=${updated.follow_up_close_agent_url})`,
    });

    return NextResponse.json(updated);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : 'Failed to update settings',
      },
      { status: 500 }
    );
  }
}
