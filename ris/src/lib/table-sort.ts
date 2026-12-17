import { useCallback, useMemo, useState } from 'react';

export type SortDirection = 'asc' | 'desc';
export type SortValue = string | number | boolean | null | undefined;

export interface SortState<K extends string> {
  key: K | null;
  direction: SortDirection;
}

const PRIORITY_RANKS: Record<string, number> = {
  STAT: 3,
  URGENT: 2,
  ROUTINE: 1,
};

/**
 * Parses a date or ISO timestamp string into epoch milliseconds, returning null if empty or invalid.
 */
export function toTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Maps order priority labels to numeric sort ranks (STAT > Urgent > Routine).
 */
export function priorityRank(priority: string | null | undefined): number {
  if (!priority) return 0;
  return PRIORITY_RANKS[priority.trim().toUpperCase()] ?? 0;
}

function isEmptySortValue(value: SortValue): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'number') return Number.isNaN(value);
  if (typeof value === 'string') return value.trim() === '';
  return false;
}

/**
 * Compares two sortable values while keeping null/undefined/empty values at the bottom.
 */
export function compareSortValues(
  a: SortValue,
  b: SortValue,
  direction: SortDirection
): number {
  const aEmpty = isEmptySortValue(a);
  const bEmpty = isEmptySortValue(b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  let cmp = 0;
  if (typeof a === 'number' && typeof b === 'number') {
    cmp = a - b;
  } else if (typeof a === 'boolean' && typeof b === 'boolean') {
    cmp = Number(a) - Number(b);
  } else {
    cmp = String(a).localeCompare(String(b), undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  }

  return direction === 'asc' ? cmp : -cmp;
}

export interface UseTableSortOptions<T, K extends string> {
  accessors: Record<K, (row: T) => SortValue>;
  initialKey?: K | null;
  initialDirection?: SortDirection;
  defaultComparator?: (a: T, b: T) => number;
  descFirstKeys?: readonly K[];
}

/**
 * Client-side table sorting hook with deterministic tie-breaking and configurable initial order.
 */
export function useTableSort<T, K extends string>(
  rows: readonly T[],
  options: UseTableSortOptions<T, K>
) {
  const {
    accessors,
    initialKey = null,
    initialDirection = 'desc',
    defaultComparator,
    descFirstKeys = [],
  } = options;

  const [sort, setSort] = useState<SortState<K>>({
    key: initialKey,
    direction: initialDirection,
  });

  const descFirstSet = useMemo(
    () => new Set<string>(descFirstKeys),
    [descFirstKeys]
  );

  const onSort = useCallback(
    (key: K) => {
      setSort((prev) => {
        if (prev.key === key) {
          return {
            key,
            direction: prev.direction === 'asc' ? 'desc' : 'asc',
          };
        }
        return {
          key,
          direction: descFirstSet.has(key) ? 'desc' : 'asc',
        };
      });
    },
    [descFirstSet]
  );

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    if (sort.key === null) {
      if (defaultComparator) {
        copy.sort(defaultComparator);
      }
      return copy;
    }

    const accessor = accessors[sort.key];
    if (!accessor) {
      if (defaultComparator) {
        copy.sort(defaultComparator);
      }
      return copy;
    }

    copy.sort((a, b) => {
      const cmp = compareSortValues(accessor(a), accessor(b), sort.direction);
      if (cmp !== 0) return cmp;
      return defaultComparator ? defaultComparator(a, b) : 0;
    });
    return copy;
  }, [rows, sort, accessors, defaultComparator]);

  return {
    sortedRows,
    sortKey: sort.key,
    sortDirection: sort.direction,
    onSort,
  };
}
