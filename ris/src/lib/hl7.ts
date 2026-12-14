import type Database from 'better-sqlite3';
import { nowIso, toDicomDate, toDicomTime } from './date-utils';
import type {
  Hl7Message,
  Hl7MessageType,
  Patient,
  RadiologyOrder,
  RadiologyReport,
} from './types';

export interface EmitHl7Params {
  type: Hl7MessageType;
  order?: Partial<RadiologyOrder> | null;
  patient?: Partial<Patient> | null;
  report?: Partial<RadiologyReport> | null;
  actorUsername?: string | null;
  forceStatus?: string | null;
}

function formatHl7Timestamp(iso?: string | null): string {
  const datePart = toDicomDate(iso);
  const timePart = toDicomTime(iso);
  return `${datePart}${timePart}`;
}

function sanitizeHl7Text(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\r?\n/g, '~').replace(/\|/g, '/').trim();
}

export function buildHl7MessageText(
  params: EmitHl7Params,
  resolvedPatient: Partial<Patient> | null
): string {
  const { type, order, report } = params;
  const ts = formatHl7Timestamp(nowIso());
  const msgCtrlId = `MSG${Date.now()}${Math.floor(Math.random() * 900 + 100)}`;

  const receivingApp = type.startsWith('ORU')
    ? 'EMR'
    : type.startsWith('ADT')
      ? 'MPI'
      : 'PACS';

  const mrn = resolvedPatient?.mrn || order?.mrn || 'UNKNOWN';
  const familyName = sanitizeHl7Text(resolvedPatient?.legal_family_name) || 'UNKNOWN';
  const givenName = sanitizeHl7Text(resolvedPatient?.legal_given_name) || 'UNKNOWN';
  const dob = resolvedPatient?.date_of_birth
    ? resolvedPatient.date_of_birth.replace(/[^0-9]/g, '').slice(0, 8)
    : '';
  const sex = resolvedPatient?.administrative_sex || 'O';
  const phone = sanitizeHl7Text(resolvedPatient?.mobile_phone);

  const segments: string[] = [
    `MSH|^~\\&|PERSISTRIS|METRO_RAD|${receivingApp}|METRO_HOSP|${ts}||${type}|${msgCtrlId}|P|2.5`,
    `PID|1||${mrn}^^^METRO_HOSP_MPI||${familyName}^${givenName}||${dob}|${sex}|||||${phone}`,
  ];

  if (order) {
    const acc = order.accession_number || '-';
    const procCode = sanitizeHl7Text(order.requested_procedure_code) || 'PROC';
    const procDesc =
      sanitizeHl7Text(order.requested_procedure_description) || 'Imaging Exam';
    const referrer =
      sanitizeHl7Text(
        order.referring_provider_name || order.ordering_provider_name
      ) || 'Ordering Provider';
    const modality = order.modality || 'OT';

    if (type.startsWith('ORM')) {
      const orderControl =
        order.order_status === 'Cancelled'
          ? 'CA'
          : order.order_status === 'Arrived' || order.order_status === 'In Progress'
            ? 'SC'
            : 'NW';
      const statusFlag = order.order_status || 'Scheduled';
      segments.push(`ORC|${orderControl}|${acc}|||${statusFlag}`);
      segments.push(
        `OBR|1|${acc}||${procCode}^${procDesc}|||${ts}|||||||||${referrer}||||||||${modality}`
      );
    } else if (type.startsWith('SIU')) {
      const schedDt = order.scheduled_date_time
        ? `${toDicomDate(order.scheduled_date_time)}${toDicomTime(order.scheduled_date_time).slice(0, 4)}`
        : ts.slice(0, 12);
      const room = sanitizeHl7Text(order.scheduled_location) || `${modality} Suite 1`;
      const aeTitle = sanitizeHl7Text(order.scheduled_station_ae_title) || `DAL_${modality}_01`;
      segments.push(`SCH|${acc}||||||${procDesc}|||${schedDt}`);
      segments.push(`AIL|1||${room}^${aeTitle}`);
    } else if (type.startsWith('ORU')) {
      const resultChar =
        report?.report_status === 'Final' || order.result_status === 'Final'
          ? 'F'
          : 'P';
      segments.push(
        `OBR|1|${acc}||${procCode}^${procDesc}|||||||||||||||||||${resultChar}`
      );
      if (report) {
        segments.push(
          `OBX|1|TX|FINDINGS||${sanitizeHl7Text(report.findings) || 'No findings recorded.'}`
        );
        segments.push(
          `OBX|2|TX|IMPRESSION||${sanitizeHl7Text(report.impression) || 'No impression recorded.'}`
        );
        if (report.critical_finding_flag) {
          segments.push('OBX|3|CE|CRITICAL||Y');
        }
      }
    }
  }

  return segments.join('\r\n');
}

export function emitHl7Message(
  db: Database.Database,
  params: EmitHl7Params
): Hl7Message {
  let resolvedPatient: Partial<Patient> | null = params.patient ?? null;
  if (!resolvedPatient && params.order?.mrn) {
    const row = db
      .prepare('SELECT * FROM patients WHERE mrn = ? LIMIT 1')
      .get(params.order.mrn) as Patient | undefined;
    if (row) {
      resolvedPatient = row;
    }
  }

  const rawMessage = buildHl7MessageText(params, resolvedPatient);
  const ackStatus = params.forceStatus?.trim() || 'AA – Accepted';
  const accessionNumber = params.order?.accession_number ?? null;
  const mrn = resolvedPatient?.mrn ?? params.order?.mrn ?? null;
  const createdAt = nowIso();

  const info = db
    .prepare(
      `INSERT INTO hl7_messages (
        msg_type, accession_number, mrn, ack_status, raw_message, actor_username, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.type,
      accessionNumber,
      mrn,
      ackStatus,
      rawMessage,
      params.actorUsername ?? 'system',
      createdAt
    );

  return db
    .prepare('SELECT * FROM hl7_messages WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as Hl7Message;
}
