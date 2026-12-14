import { NextRequest, NextResponse } from 'next/server';
import type { RawAiDraftRow } from '@/lib/ai-agent';
import { getSessionUser } from '@/lib/auth';
import { getDb } from '@/lib/db';

function verifyServiceBasicAuth(req: NextRequest): boolean {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return false;
  }
  try {
    const encoded = authHeader.slice(6).trim();
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const sepIdx = decoded.indexOf(':');
    if (sepIdx === -1) return false;
    const user = decoded.slice(0, sepIdx);
    const pass = decoded.slice(sepIdx + 1);
    const expectedUser = process.env.ORTHANC_SERVICE_USER || 'ris_service';
    const expectedPass =
      process.env.ORTHANC_SERVICE_PASSWORD || 'RisSync@123';
    return user === expectedUser && pass === expectedPass;
  } catch {
    return false;
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ studyUid: string }> }
) {
  const sessionUser = await getSessionUser(req);
  const serviceAuthorized = verifyServiceBasicAuth(req);

  if (!sessionUser && !serviceAuthorized) {
    return NextResponse.json(
      { error: 'Authentication required' },
      { status: 401 }
    );
  }

  const { studyUid } = await context.params;
  const decodedUid = decodeURIComponent(studyUid).trim();
  if (!decodedUid) {
    return NextResponse.json({ status: 'none' });
  }

  const db = getDb();
  let draft = db
    .prepare(
      'SELECT * FROM ai_drafts WHERE study_instance_uid = ? ORDER BY created_at DESC LIMIT 1'
    )
    .get(decodedUid) as RawAiDraftRow | undefined;

  if (!draft) {
    draft = db
      .prepare(
        `SELECT d.*
         FROM ai_drafts d
         INNER JOIN radiology_orders o ON o.record_id = d.record_id
         WHERE o.study_instance_uid = ?
         ORDER BY d.created_at DESC
         LIMIT 1`
      )
      .get(decodedUid) as RawAiDraftRow | undefined;
  }

  if (!draft) {
    return NextResponse.json({ status: 'none' });
  }

  return NextResponse.json({
    status: 'available',
    result: {
      summary: draft.summary,
      recommendation: draft.recommendation,
      severity: draft.severity,
      severityReason: draft.severity_reason,
      confidence: draft.overall_confidence,
      model: draft.model,
      source: draft.source,
      createdAt: draft.created_at,
      impression: draft.impression,
      critical: Boolean(draft.critical_flag),
    },
  });
}
