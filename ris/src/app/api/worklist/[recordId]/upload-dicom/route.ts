import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { nowIso, toDicomDate } from '@/lib/date-utils';
import { getDb, writeAuditLog } from '@/lib/db';
import {
  getViewerUrls,
  uploadDicomsToBothPacs,
  type DicomOrderMetadata,
} from '@/lib/pacs-client';
import { getOrderWithContextById } from '@/lib/queries';
import type { PacsTier, Patient, RadiologyOrder } from '@/lib/types';

const MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MB per DICOM file

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ recordId: string }> }
) {
  const auth = await requireAuth(req, ['ADMIN', 'TECHNOLOGIST']);
  if ('response' in auth) return auth.response;

  const { recordId } = await context.params;
  const db = getDb();

  const order = db
    .prepare('SELECT * FROM radiology_orders WHERE record_id = ? LIMIT 1')
    .get(recordId) as RadiologyOrder | undefined;
  if (!order) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  const patient = db
    .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
    .get(order.mrn) as Patient | undefined;
  if (!patient) {
    return NextResponse.json({ error: 'Patient not found for order' }, { status: 404 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { error: 'Expected multipart/form-data payload with DICOM files' },
      { status: 400 }
    );
  }

  const rawEntries = [
    ...formData.getAll('files'),
    ...formData.getAll('file'),
  ];
  const fileObjects = rawEntries.filter(
    (entry): entry is File => typeof entry !== 'string' && typeof entry.arrayBuffer === 'function'
  );

  if (fileObjects.length === 0) {
    return NextResponse.json(
      { error: 'No DICOM files were attached' },
      { status: 400 }
    );
  }

  const filesToUpload: Array<{ name: string; buffer: Buffer }> = [];
  for (const file of fileObjects) {
    if (file.size <= 0) {
      return NextResponse.json(
        { error: `File "${file.name}" is empty` },
        { status: 400 }
      );
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        { error: `File "${file.name}" exceeds the 100 MB per-file limit` },
        { status: 400 }
      );
    }
    const ab = await file.arrayBuffer();
    filesToUpload.push({
      name: file.name || 'instance.dcm',
      buffer: Buffer.from(ab),
    });
  }

  const studyInstanceUid =
    order.study_instance_uid?.trim() ||
    `1.2.826.0.1.3680043.8.498.${Date.now()}.${Math.floor(Math.random() * 1000000)}`;

  const metadata: DicomOrderMetadata = {
    patientId: patient.mrn,
    patientName: `${patient.legal_family_name}^${patient.legal_given_name}`,
    patientBirthDate: toDicomDate(patient.date_of_birth),
    patientSex: patient.administrative_sex || 'O',
    accessionNumber: order.accession_number,
    studyInstanceUID: studyInstanceUid,
    studyDescription: order.requested_procedure_description,
    modality: order.modality,
  };

  const uploadResult = await uploadDicomsToBothPacs(filesToUpload, metadata);

  const ts = nowIso();
  const activeStored = uploadResult.active.storedCount > 0;
  const archiveStored = uploadResult.archive.storedCount > 0;

  let resolvedTier: PacsTier | null = null;
  let resolvedInstanceCount = 0;

  if (activeStored) {
    resolvedTier = 'ACTIVE';
    resolvedInstanceCount = Math.max(
      uploadResult.active.studyInstanceCount,
      uploadResult.active.storedCount
    );
  } else if (archiveStored) {
    resolvedTier = 'ARCHIVE';
    resolvedInstanceCount = Math.max(
      uploadResult.archive.studyInstanceCount,
      uploadResult.archive.storedCount
    );
  }

  if (resolvedTier) {
    db.prepare(`
      UPDATE radiology_orders
      SET pacs_tier = ?,
          pacs_instance_count = CASE WHEN ? > 0 THEN ? ELSE pacs_instance_count END,
          study_instance_uid = ?,
          pacs_last_synced_at = ?,
          last_updated_date_time = ?
      WHERE record_id = ?
    `).run(
      resolvedTier,
      resolvedInstanceCount,
      resolvedInstanceCount,
      uploadResult.studyInstanceUID,
      ts,
      ts,
      order.record_id
    );
  }

  writeAuditLog(db, {
    event_type: 'DICOM_DUAL_UPLOAD',
    actor_username: auth.user.username,
    record_id: order.record_id,
    accession_number: order.accession_number,
    study_instance_uid: uploadResult.studyInstanceUID,
    target_tier: resolvedTier,
    details: `Uploaded ${uploadResult.totalFiles} DICOM file(s) -> Active: ${uploadResult.active.storedCount}/${uploadResult.totalFiles} (online=${uploadResult.active.online}, failed=${uploadResult.active.failedCount}), Archive: ${uploadResult.archive.storedCount}/${uploadResult.totalFiles} (online=${uploadResult.archive.online}, failed=${uploadResult.archive.failedCount})`,
  });

  const updatedOrder = getOrderWithContextById(recordId);
  const orthancStudyId =
    uploadResult.active.orthancStudyId || uploadResult.archive.orthancStudyId;
  const viewerUrls = getViewerUrls(
    resolvedTier ?? updatedOrder?.pacs_tier ?? 'NONE',
    uploadResult.studyInstanceUID,
    orthancStudyId,
    {
      mrn: patient.mrn,
      accessionNumber: order.accession_number,
    }
  );

  const bothFullyStored =
    uploadResult.active.storedCount === uploadResult.totalFiles &&
    uploadResult.archive.storedCount === uploadResult.totalFiles;

  return NextResponse.json({
    ok: bothFullyStored,
    partial: (activeStored || archiveStored) && !bothFullyStored,
    uploadResult,
    order: updatedOrder,
    viewerUrls,
  });
}
