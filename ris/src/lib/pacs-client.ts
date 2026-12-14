import { toDicomDate, toDicomTime } from './date-utils';
import { getDb } from './db';
import type {
  PacsHealthResponse,
  PacsServerHealth,
  PacsTier,
  Patient,
  RadiologyOrder,
  ViewerUrls,
} from './types';

function getConfig() {
  return {
    activeUrl: (
      process.env.ORTHANC_ACTIVE_URL || 'http://localhost:8042'
    ).replace(/\/+$/, ''),
    archiveUrl: (
      process.env.ORTHANC_ARCHIVE_URL || 'http://localhost:8043'
    ).replace(/\/+$/, ''),
    activePublicUrl: (
      process.env.ORTHANC_ACTIVE_PUBLIC_URL || 'http://localhost:8042'
    ).replace(/\/+$/, ''),
    archivePublicUrl: (
      process.env.ORTHANC_ARCHIVE_PUBLIC_URL || 'http://localhost:8043'
    ).replace(/\/+$/, ''),
    serviceUser: process.env.ORTHANC_SERVICE_USER || 'ris_service',
    servicePassword: process.env.ORTHANC_SERVICE_PASSWORD || 'RisSync@123',
    activePeerName: process.env.ORTHANC_ACTIVE_PEER_NAME || 'active',
    archivePeerName: process.env.ORTHANC_ARCHIVE_PEER_NAME || 'archive',
  };
}

function authHeader(): string {
  const { serviceUser, servicePassword } = getConfig();
  return `Basic ${Buffer.from(`${serviceUser}:${servicePassword}`).toString('base64')}`;
}

export function getPublicBaseUrl(tier: 'ACTIVE' | 'ARCHIVE'): string {
  const cfg = getConfig();
  return tier === 'ARCHIVE' ? cfg.archivePublicUrl : cfg.activePublicUrl;
}

export function getInternalBaseUrl(tier: 'ACTIVE' | 'ARCHIVE'): string {
  const cfg = getConfig();
  return tier === 'ARCHIVE' ? cfg.archiveUrl : cfg.activeUrl;
}

function getConfiguredPacsUrlTemplate(): string {
  try {
    const db = getDb();
    const row = db
      .prepare("SELECT value FROM app_settings WHERE key = 'pacs_url_template' LIMIT 1")
      .get() as { value: string } | undefined;
    return row?.value?.trim() || '';
  } catch {
    return '';
  }
}

export function getViewerUrls(
  tier: PacsTier | string | null | undefined,
  studyInstanceUid?: string | null,
  orthancStudyId?: string | null,
  options?: {
    mrn?: string | null;
    accessionNumber?: string | null;
    pacsUrlTemplate?: string | null;
  }
): ViewerUrls {
  if (!tier || tier === 'NONE') {
    return {
      persistentViewerUrl: null,
      ohifViewerUrl: null,
      explorerUrl: null,
    };
  }
  const normalizedTier: 'ACTIVE' | 'ARCHIVE' =
    tier === 'ARCHIVE' ? 'ARCHIVE' : 'ACTIVE';
  const base = getPublicBaseUrl(normalizedTier);
  const uid = studyInstanceUid?.trim();

  const template =
    options?.pacsUrlTemplate !== undefined
      ? (options.pacsUrlTemplate || '').trim()
      : getConfiguredPacsUrlTemplate();

  let persistentViewerUrl: string | null = null;
  if (template && (uid || options?.accessionNumber || options?.mrn)) {
    persistentViewerUrl = template
      .replace(/\{mrn\}/g, encodeURIComponent(options?.mrn || ''))
      .replace(/\{acc\}/g, encodeURIComponent(options?.accessionNumber || ''))
      .replace(/\{studyUid\}/g, encodeURIComponent(uid || ''));
  } else if (uid) {
    persistentViewerUrl = `${base}/persistent-vision/index.html?study=${encodeURIComponent(uid)}`;
  }

  return {
    persistentViewerUrl,
    ohifViewerUrl: uid
      ? `${base}/ohif/viewer?StudyInstanceUIDs=${encodeURIComponent(uid)}`
      : null,
    explorerUrl: orthancStudyId
      ? `${base}/ui/app/#/studies/${encodeURIComponent(orthancStudyId)}`
      : `${base}/ui/app/`,
  };
}

export async function checkOrthancHealth(
  tier: 'ACTIVE' | 'ARCHIVE'
): Promise<PacsServerHealth> {
  const url = getInternalBaseUrl(tier);
  const publicUrl = getPublicBaseUrl(tier);

  try {
    const sysRes = await fetch(`${url}/system`, {
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(2500),
      cache: 'no-store',
    });

    if (!sysRes.ok) {
      return {
        tier,
        online: false,
        url,
        publicUrl,
        name: null,
        dicomAet: null,
        version: null,
        studyCount: null,
        instanceCount: null,
        storageCompression: null,
        error: `HTTP ${sysRes.status} from ${url}/system`,
      };
    }

    const sysJson = (await sysRes.json()) as Record<string, unknown>;
    let studyCount: number | null = null;
    let instanceCount: number | null = null;

    try {
      const statsRes = await fetch(`${url}/statistics`, {
        headers: { Authorization: authHeader() },
        signal: AbortSignal.timeout(2500),
        cache: 'no-store',
      });
      if (statsRes.ok) {
        const stats = (await statsRes.json()) as Record<string, unknown>;
        studyCount =
          typeof stats.CountStudies === 'number' ? stats.CountStudies : null;
        instanceCount =
          typeof stats.CountInstances === 'number'
            ? stats.CountInstances
            : null;
      }
    } catch {
      // ignore statistics failure when /system succeeded
    }

    return {
      tier,
      online: true,
      url,
      publicUrl,
      name: typeof sysJson.Name === 'string' ? sysJson.Name : null,
      dicomAet: typeof sysJson.DicomAet === 'string' ? sysJson.DicomAet : null,
      version: typeof sysJson.Version === 'string' ? sysJson.Version : null,
      studyCount,
      instanceCount,
      storageCompression:
        typeof sysJson.StorageCompression === 'boolean'
          ? sysJson.StorageCompression
          : null,
      error: null,
    };
  } catch (err) {
    return {
      tier,
      online: false,
      url,
      publicUrl,
      name: null,
      dicomAet: null,
      version: null,
      studyCount: null,
      instanceCount: null,
      storageCompression: null,
      error: err instanceof Error ? err.message : 'Orthanc unreachable',
    };
  }
}

export async function getAllPacsHealth(): Promise<PacsHealthResponse> {
  const [active, archive] = await Promise.all([
    checkOrthancHealth('ACTIVE'),
    checkOrthancHealth('ARCHIVE'),
  ]);
  return {
    active,
    archive,
    checkedAt: new Date().toISOString(),
  };
}

export interface MwlSyncResult {
  synced: boolean;
  offline: boolean;
  message: string;
}

export async function syncOrderToActiveMwl(
  order: RadiologyOrder,
  patient: Pick<
    Patient,
    'mrn' | 'legal_family_name' | 'legal_given_name' | 'date_of_birth' | 'administrative_sex'
  >
): Promise<MwlSyncResult> {
  const url = `${getInternalBaseUrl('ACTIVE')}/ris-sync/worklist`;
  const payload = {
    accessionNumber: order.accession_number,
    patientId: patient.mrn,
    patientName: `${patient.legal_family_name}^${patient.legal_given_name}`,
    patientBirthDate: toDicomDate(patient.date_of_birth),
    patientSex: patient.administrative_sex || 'O',
    modality: order.modality,
    scheduledStationAet: order.scheduled_station_ae_title || `DAL_${order.modality}_01`,
    scheduledStartDate: toDicomDate(order.scheduled_date_time || order.order_date_time),
    scheduledStartTime: toDicomTime(order.scheduled_date_time || order.order_date_time),
    procedureDescription: order.requested_procedure_description,
    scheduledProcedureStepId:
      order.scheduled_procedure_step_id || `SPS-${order.accession_number}`,
    requestedProcedureId:
      order.requested_procedure_id || `RP-${order.accession_number}`,
    studyInstanceUID: order.study_instance_uid || '',
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: authHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        synced: false,
        offline: false,
        message: `Orthanc Active MWL sync returned HTTP ${res.status}: ${text}`,
      };
    }

    return {
      synced: true,
      offline: false,
      message: `Synced MWL .wl for ${order.accession_number} to Orthanc Active`,
    };
  } catch (err) {
    return {
      synced: false,
      offline: true,
      message: `Orthanc Active offline during MWL sync (${err instanceof Error ? err.message : 'unreachable'})`,
    };
  }
}

export async function deleteOrderFromActiveMwl(
  accessionNumber: string
): Promise<MwlSyncResult> {
  const url = `${getInternalBaseUrl('ACTIVE')}/ris-sync/worklist/${encodeURIComponent(accessionNumber)}`;
  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) {
      return {
        synced: false,
        offline: false,
        message: `MWL delete returned HTTP ${res.status}`,
      };
    }
    return {
      synced: true,
      offline: false,
      message: `Removed MWL .wl for ${accessionNumber} from Orthanc Active`,
    };
  } catch (err) {
    return {
      synced: false,
      offline: true,
      message: `Orthanc Active offline during MWL delete (${err instanceof Error ? err.message : 'unreachable'})`,
    };
  }
}

interface OrthancFindStudy {
  ID: string;
  MainDicomTags?: Record<string, string>;
  Series?: string[];
}

async function findStudyOnOrthanc(
  tier: 'ACTIVE' | 'ARCHIVE',
  accession: string,
  studyInstanceUid?: string | null
): Promise<{
  online: boolean;
  available: boolean;
  orthancStudyId: string | null;
  studyInstanceUID: string | null;
  instanceCount: number;
  error: string | null;
}> {
  const base = getInternalBaseUrl(tier);
  try {
    const query: Record<string, string> = studyInstanceUid
      ? { StudyInstanceUID: studyInstanceUid }
      : { AccessionNumber: accession };

    let res = await fetch(`${base}/tools/find`, {
      method: 'POST',
      headers: {
        Authorization: authHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        Level: 'Study',
        Query: query,
        Expand: true,
      }),
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });

    if (!res.ok) {
      return {
        online: false,
        available: false,
        orthancStudyId: null,
        studyInstanceUID: null,
        instanceCount: 0,
        error: `HTTP ${res.status}`,
      };
    }

    let matches = (await res.json()) as OrthancFindStudy[];
    if (matches.length === 0 && studyInstanceUid && accession) {
      res = await fetch(`${base}/tools/find`, {
        method: 'POST',
        headers: {
          Authorization: authHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          Level: 'Study',
          Query: { AccessionNumber: accession },
          Expand: true,
        }),
        signal: AbortSignal.timeout(3000),
        cache: 'no-store',
      });
      if (res.ok) {
        matches = (await res.json()) as OrthancFindStudy[];
      }
    }

    if (!matches.length) {
      return {
        online: true,
        available: false,
        orthancStudyId: null,
        studyInstanceUID: null,
        instanceCount: 0,
        error: null,
      };
    }

    const studyId = matches[0].ID;
    const foundUid =
      matches[0].MainDicomTags?.StudyInstanceUID || studyInstanceUid || null;

    const instRes = await fetch(`${base}/studies/${studyId}/instances`, {
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });
    const instances = instRes.ok ? ((await instRes.json()) as unknown[]) : [];

    return {
      online: true,
      available: true,
      orthancStudyId: studyId,
      studyInstanceUID: foundUid,
      instanceCount: instances.length,
      error: null,
    };
  } catch (err) {
    return {
      online: false,
      available: false,
      orthancStudyId: null,
      studyInstanceUID: null,
      instanceCount: 0,
      error: err instanceof Error ? err.message : 'Orthanc unreachable',
    };
  }
}

export async function queryStudyOnBothTiers(
  accession: string,
  studyInstanceUid?: string | null,
  mrn?: string | null
) {
  const [active, archive] = await Promise.all([
    findStudyOnOrthanc('ACTIVE', accession, studyInstanceUid),
    findStudyOnOrthanc('ARCHIVE', accession, studyInstanceUid),
  ]);

  return {
    active: {
      ...active,
      viewerUrls: active.available
        ? getViewerUrls(
            'ACTIVE',
            active.studyInstanceUID || studyInstanceUid,
            active.orthancStudyId,
            { mrn, accessionNumber: accession }
          )
        : getViewerUrls('NONE'),
    },
    archive: {
      ...archive,
      viewerUrls: archive.available
        ? getViewerUrls(
            'ARCHIVE',
            archive.studyInstanceUID || studyInstanceUid,
            archive.orthancStudyId,
            { mrn, accessionNumber: accession }
          )
        : getViewerUrls('NONE'),
    },
  };
}

export class PacsOfflineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PacsOfflineError';
  }
}

export class PacsTransferError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'PacsTransferError';
    this.statusCode = statusCode;
  }
}

export interface VerifiedMoveParams {
  accessionNumber: string;
  studyInstanceUid?: string | null;
  sourceTier: 'ACTIVE' | 'ARCHIVE';
  targetTier: 'ACTIVE' | 'ARCHIVE';
}

export interface VerifiedMoveResult {
  sourceStudyId: string;
  destStudyId: string;
  sourceInstanceCount: number;
  destInstanceCount: number;
  studyInstanceUid: string | null;
  verified: boolean;
}

export async function verifiedMoveStudy(
  params: VerifiedMoveParams
): Promise<VerifiedMoveResult> {
  const { accessionNumber, studyInstanceUid, sourceTier, targetTier } = params;
  if (sourceTier === targetTier) {
    throw new PacsTransferError(
      `Study is already in ${targetTier} tier`,
      400
    );
  }

  const cfg = getConfig();
  const [sourceHealth, targetHealth] = await Promise.all([
    checkOrthancHealth(sourceTier),
    checkOrthancHealth(targetTier),
  ]);

  if (!sourceHealth.online || !targetHealth.online) {
    const offlineServers: string[] = [];
    if (!sourceHealth.online) {
      offlineServers.push(`Orthanc ${sourceTier} (${sourceHealth.url})`);
    }
    if (!targetHealth.online) {
      offlineServers.push(`Orthanc ${targetTier} (${targetHealth.url})`);
    }
    throw new PacsOfflineError(
      `Cannot perform Verified Move: ${offlineServers.join(' and ')} unreachable. Start Orthanc servers to transfer studies.`
    );
  }

  const sourceUrl = getInternalBaseUrl(sourceTier);
  const targetUrl = getInternalBaseUrl(targetTier);
  const peerName =
    targetTier === 'ARCHIVE' ? cfg.archivePeerName : cfg.activePeerName;

  // Step 1: Locate study on source Orthanc
  const sourceLookup = await findStudyOnOrthanc(
    sourceTier,
    accessionNumber,
    studyInstanceUid
  );
  if (!sourceLookup.online) {
    throw new PacsOfflineError(
      `Orthanc ${sourceTier} went offline during study lookup`
    );
  }
  if (!sourceLookup.available || !sourceLookup.orthancStudyId) {
    throw new PacsTransferError(
      `Study for accession ${accessionNumber} was not found on Orthanc ${sourceTier}`,
      404
    );
  }

  const resolvedUid = sourceLookup.studyInstanceUID || studyInstanceUid || null;

  // Step 2: Synchronous peer store from source -> target
  const storeRes = await fetch(`${sourceUrl}/peers/${encodeURIComponent(peerName)}/store`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      Resources: [sourceLookup.orthancStudyId],
      Synchronous: true,
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!storeRes.ok) {
    const errBody = await storeRes.text().catch(() => '');
    throw new PacsTransferError(
      `Orthanc Peer transfer (${sourceTier} -> ${peerName}) failed with HTTP ${storeRes.status}: ${errBody}`,
      502
    );
  }

  // Step 3: Verify destination study & instance count on target Orthanc
  const destLookup = await findStudyOnOrthanc(
    targetTier,
    accessionNumber,
    resolvedUid
  );
  if (!destLookup.online) {
    throw new PacsOfflineError(
      `Orthanc ${targetTier} became unreachable during destination verification`
    );
  }
  if (
    !destLookup.available ||
    !destLookup.orthancStudyId ||
    destLookup.instanceCount < sourceLookup.instanceCount ||
    destLookup.instanceCount === 0
  ) {
    throw new PacsTransferError(
      `Destination verification failed on ${targetTier}: expected ${sourceLookup.instanceCount} instances, found ${destLookup.instanceCount}. Source study was NOT deleted.`,
      502
    );
  }

  // Confirm destination study details via GET /studies/{id}
  const destStudyRes = await fetch(
    `${targetUrl}/studies/${encodeURIComponent(destLookup.orthancStudyId)}`,
    {
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!destStudyRes.ok) {
    throw new PacsTransferError(
      `Destination study GET /studies/${destLookup.orthancStudyId} failed on ${targetTier}. Source study was NOT deleted.`,
      502
    );
  }

  // Step 4: Delete study from source Orthanc only after verification
  const delRes = await fetch(
    `${sourceUrl}/studies/${encodeURIComponent(sourceLookup.orthancStudyId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(5000),
    }
  );
  if (!delRes.ok) {
    throw new PacsTransferError(
      `Study copied & verified on ${targetTier}, but source cleanup DELETE failed on ${sourceTier} (HTTP ${delRes.status}).`,
      502
    );
  }

  return {
    sourceStudyId: sourceLookup.orthancStudyId,
    destStudyId: destLookup.orthancStudyId,
    sourceInstanceCount: sourceLookup.instanceCount,
    destInstanceCount: destLookup.instanceCount,
    studyInstanceUid: resolvedUid,
    verified: true,
  };
}

export interface DicomOrderMetadata {
  patientId: string;
  patientName: string;
  patientBirthDate: string;
  patientSex: string;
  accessionNumber: string;
  studyInstanceUID: string;
  studyDescription: string;
  modality: string;
}

export interface TierUploadSummary {
  tier: 'ACTIVE' | 'ARCHIVE';
  online: boolean;
  storedCount: number;
  failedCount: number;
  studyInstanceCount: number;
  orthancStudyId: string | null;
  studyInstanceUID: string | null;
  instanceIds: string[];
  errors: string[];
}

export interface DualPacsUploadResult {
  totalFiles: number;
  studyInstanceUID: string;
  active: TierUploadSummary;
  archive: TierUploadSummary;
}

export async function uploadDicomsToTier(
  tier: 'ACTIVE' | 'ARCHIVE',
  files: Array<{ name: string; buffer: Buffer }>,
  metadata: DicomOrderMetadata
): Promise<TierUploadSummary> {
  const baseUrl = getInternalBaseUrl(tier);
  const summary: TierUploadSummary = {
    tier,
    online: true,
    storedCount: 0,
    failedCount: 0,
    studyInstanceCount: 0,
    orthancStudyId: null,
    studyInstanceUID: metadata.studyInstanceUID || null,
    instanceIds: [],
    errors: [],
  };

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    if (!summary.online) {
      summary.failedCount += 1;
      continue;
    }

    try {
      const res = await fetch(`${baseUrl}/ris-sync/ingest-dicom`, {
        method: 'POST',
        headers: {
          Authorization: authHeader(),
          'Content-Type': 'application/dicom',
          'X-RIS-Patient-ID': encodeURIComponent(metadata.patientId || ''),
          'X-RIS-Patient-Name': encodeURIComponent(metadata.patientName || ''),
          'X-RIS-Patient-BirthDate': encodeURIComponent(
            metadata.patientBirthDate || ''
          ),
          'X-RIS-Patient-Sex': encodeURIComponent(metadata.patientSex || ''),
          'X-RIS-Accession-Number': encodeURIComponent(
            metadata.accessionNumber || ''
          ),
          'X-RIS-Study-UID': encodeURIComponent(metadata.studyInstanceUID || ''),
          'X-RIS-Study-Description': encodeURIComponent(
            metadata.studyDescription || ''
          ),
          'X-RIS-Modality': encodeURIComponent(metadata.modality || ''),
          'X-RIS-Suppress-Webhook': '1',
        },
        body: new Uint8Array(file.buffer),
        signal: AbortSignal.timeout(30000),
      });

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        const reason = errJson?.error || `HTTP ${res.status}`;
        summary.failedCount += 1;
        summary.errors.push(`${file.name}: ${reason}`);
        continue;
      }

      const data = (await res.json()) as {
        ID?: string;
        ParentStudy?: string;
        StudyInstanceUID?: string;
        StudyInstanceCount?: number;
      };
      summary.storedCount += 1;
      if (data.ID) summary.instanceIds.push(data.ID);
      if (data.ParentStudy) summary.orthancStudyId = data.ParentStudy;
      if (data.StudyInstanceUID)
        summary.studyInstanceUID = data.StudyInstanceUID;
      if (typeof data.StudyInstanceCount === 'number') {
        summary.studyInstanceCount = Math.max(
          summary.studyInstanceCount,
          data.StudyInstanceCount
        );
      }
    } catch (err) {
      summary.online = false;
      summary.failedCount += 1;
      const msg =
        err instanceof Error ? err.message : `Orthanc ${tier} unreachable`;
      summary.errors.push(`${file.name}: ${msg}`);
    }
  }

  return summary;
}

export async function uploadDicomsToBothPacs(
  files: Array<{ name: string; buffer: Buffer }>,
  metadata: DicomOrderMetadata
): Promise<DualPacsUploadResult> {
  const [active, archive] = await Promise.all([
    uploadDicomsToTier('ACTIVE', files, metadata),
    uploadDicomsToTier('ARCHIVE', files, metadata),
  ]);
  return {
    totalFiles: files.length,
    studyInstanceUID:
      active.studyInstanceUID ||
      archive.studyInstanceUID ||
      metadata.studyInstanceUID,
    active,
    archive,
  };
}
