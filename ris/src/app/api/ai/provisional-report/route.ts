import { NextRequest, NextResponse } from 'next/server';
import {
  generateAndSaveAiDraft,
  hydrateAiDraftRow,
  type RawAiDraftRow,
} from '@/lib/ai-agent';
import { requireAuth } from '@/lib/auth';
import { getDb, writeAuditLog } from '@/lib/db';
import type { Patient, RadiologyOrder } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ('response' in auth) return auth.response;

  const { searchParams } = new URL(req.url);
  const recordId = searchParams.get('recordId')?.trim();
  if (!recordId) {
    return NextResponse.json(
      { error: 'recordId query parameter is required' },
      { status: 400 }
    );
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM ai_drafts WHERE record_id = ? LIMIT 1')
    .get(recordId) as RawAiDraftRow | undefined;

  return NextResponse.json({
    draft: row ? hydrateAiDraftRow(row) : null,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, ['RADIOLOGIST', 'ADMIN']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      record_id?: string;
      regenerate?: boolean;
    };
    const recordId = body.record_id?.trim();
    if (!recordId) {
      return NextResponse.json(
        { error: 'record_id is required' },
        { status: 400 }
      );
    }

    const db = getDb();
    if (!body.regenerate) {
      const existing = db
        .prepare('SELECT * FROM ai_drafts WHERE record_id = ? LIMIT 1')
        .get(recordId) as RawAiDraftRow | undefined;
      if (existing) {
        return NextResponse.json({ draft: hydrateAiDraftRow(existing) });
      }
    }

    const order = db
      .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
      .get(recordId) as RadiologyOrder | undefined;
    if (!order) {
      return NextResponse.json(
        { error: `Order ${recordId} not found` },
        { status: 404 }
      );
    }

    const patient = db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(order.mrn) as Patient | undefined;

    const draft = await generateAndSaveAiDraft(db, order, patient ?? null, {
      actorUsername: auth.user.username,
    });

    return NextResponse.json({ draft });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Failed to generate AI provisional report',
      },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAuth(req, ['RADIOLOGIST', 'ADMIN']);
  if ('response' in auth) return auth.response;

  try {
    const body = (await req.json()) as {
      record_id?: string;
      used_in_report?: boolean;
    };
    const recordId = body.record_id?.trim();
    if (!recordId) {
      return NextResponse.json(
        { error: 'record_id is required' },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM ai_drafts WHERE record_id = ? LIMIT 1')
      .get(recordId) as RawAiDraftRow | undefined;
    if (!existing) {
      return NextResponse.json(
        { error: `AI draft for ${recordId} not found` },
        { status: 404 }
      );
    }

    const usedFlag = body.used_in_report === false ? 0 : 1;
    db.prepare('UPDATE ai_drafts SET used_in_report = ? WHERE record_id = ?').run(
      usedFlag,
      recordId
    );

    if (usedFlag === 1) {
      writeAuditLog(db, {
        event_type: 'AI_DRAFT_USED',
        actor_username: auth.user.username,
        record_id: recordId,
        accession_number: existing.accession_number,
        study_instance_uid: existing.study_instance_uid,
        details: `AI provisional draft marked as used in report for ${existing.accession_number}`,
      });
    }

    const updated = db
      .prepare('SELECT * FROM ai_drafts WHERE record_id = ? LIMIT 1')
      .get(recordId) as RawAiDraftRow;

    return NextResponse.json({ draft: hydrateAiDraftRow(updated) });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : 'Failed to update AI draft',
      },
      { status: 500 }
    );
  }
}
