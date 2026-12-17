export type FloorTag =
  | 'ground floor'
  | '1st floor'
  | '2nd floor'
  | '3rd floor';

export const FLOOR_TAGS: readonly FloorTag[] = [
  'ground floor',
  '1st floor',
  '2nd floor',
  '3rd floor',
] as const;

export const ROOM_FLOOR_MAP: Record<string, FloorTag> = {
  // Ground floor
  'ED CT Scanner 1': 'ground floor',
  'ED CT Suite 1': 'ground floor',
  'X-Ray Room 1': 'ground floor',
  'X-Ray Room 3': 'ground floor',
  'Radiography Room 1': 'ground floor',
  'Portable Unit 2': 'ground floor',

  // 1st floor
  'CT Room 2': '1st floor',
  'Main CT Suite 1': '1st floor',
  'MRI Room 1': '1st floor',
  'MRI Room 2': '1st floor',
  'Main MRI Bay 2': '1st floor',
  'Pediatric MRI 1': '1st floor',

  // 2nd floor
  'Ultrasound Room 1': '2nd floor',
  'Ultrasound Room 2': '2nd floor',
  'Mammo Suite A': '2nd floor',
  'Breast Center Suite A': '2nd floor',

  // 3rd floor
  'PET/CT Suite 1': '3rd floor',
  'Nuclear Med PET Bay': '3rd floor',
  'Unit 3B Bed 12': '3rd floor',
};

const ROOM_FLOOR_MAP_LOWER = new Map<string, FloorTag>(
  Object.entries(ROOM_FLOOR_MAP).map(([room, floor]) => [
    room.toLowerCase(),
    floor,
  ])
);

const DEFAULT_FLOOR: FloorTag = '1st floor';

export function stripFloorTag(room: string): string {
  const trimmed = room.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

export function extractFloorTag(room: string | null | undefined): string {
  const trimmed = (room || '').trim();
  if (!trimmed) return '';
  const base = stripFloorTag(trimmed);
  const canonical = ROOM_FLOOR_MAP_LOWER.get(base.toLowerCase());
  if (canonical) return canonical;

  const parenMatch = trimmed.match(/\(([^)]*floor)\)\s*$/i);
  if (parenMatch) {
    return parenMatch[1].trim().toLowerCase();
  }
  return DEFAULT_FLOOR;
}

export function withFloorTag(room: string): string {
  const trimmed = room.trim();
  if (!trimmed) return '';

  const parenMatch = trimmed.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const base = parenMatch ? parenMatch[1].trim() : trimmed;
  const existingParen = parenMatch ? parenMatch[2].trim() : '';

  const canonical = ROOM_FLOOR_MAP_LOWER.get(base.toLowerCase());
  if (canonical) {
    return `${base} (${canonical})`;
  }

  if (existingParen && /floor$/i.test(existingParen)) {
    return `${base} (${existingParen.toLowerCase()})`;
  }

  return `${base} (${DEFAULT_FLOOR})`;
}
