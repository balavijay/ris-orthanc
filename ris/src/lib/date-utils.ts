const SLICE_COUNT_BY_MODALITY: Record<string, number> = {
  MR: 8,
  CT: 6,
  PT: 6,
  MG: 4,
  US: 3,
  CR: 2,
  DX: 2,
};

export function getDefaultInstanceCount(modality: string | null | undefined): number {
  const key = (modality ?? '').trim().toUpperCase();
  return SLICE_COUNT_BY_MODALITY[key] ?? 4;
}

export function excelSerialToDate(serial: number | string | null | undefined): Date | null {
  if (serial === null || serial === undefined || serial === '') return null;
  if (typeof serial === 'number' && Number.isFinite(serial)) {
    return new Date(Math.round((serial - 25569) * 86400 * 1000));
  }
  const trimmed = String(serial).trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return new Date(Math.round((num - 25569) * 86400 * 1000));
    }
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function excelSerialToIsoDate(serial: number | string | null | undefined): string | null {
  const dt = excelSerialToDate(serial);
  if (!dt) return null;
  return dt.toISOString().slice(0, 10);
}

export function excelSerialToIsoDateTime(serial: number | string | null | undefined): string | null {
  const dt = excelSerialToDate(serial);
  if (!dt) return null;
  return dt.toISOString().slice(0, 19);
}

export function nowIso(): string {
  return new Date().toISOString().slice(0, 19);
}

export function toDicomDate(value: string | null | undefined): string {
  if (!value) return new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const digits = value.replace(/[^0-9]/g, '');
  return digits.length >= 8 ? digits.slice(0, 8) : new Date().toISOString().slice(0, 10).replace(/-/g, '');
}

export function toDicomTime(value: string | null | undefined): string {
  if (!value) return '090000';
  const timePart = value.includes('T') ? value.split('T')[1] : value;
  const digits = timePart.replace(/[^0-9]/g, '');
  if (digits.length >= 6) return digits.slice(0, 6);
  if (digits.length === 4) return `${digits}00`;
  return '090000';
}
