'use client';

import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { SortDirection } from '@/lib/table-sort';

export interface SortableHeaderProps<K extends string> {
  label: React.ReactNode;
  columnKey: K;
  activeKey: K | null;
  direction: SortDirection;
  onSort: (key: K) => void;
  align?: 'left' | 'right';
  className?: string;
}

/**
 * Clickable table header cell displaying active/inactive sort indicators and aria-sort state.
 */
export function SortableHeader<K extends string>({
  label,
  columnKey,
  activeKey,
  direction,
  onSort,
  align = 'left',
  className = '',
}: SortableHeaderProps<K>) {
  const isActive = activeKey === columnKey;
  const ariaSort = isActive
    ? direction === 'asc'
      ? 'ascending'
      : 'descending'
    : 'none';

  return (
    <th className={className} aria-sort={ariaSort}>
      <button
        type="button"
        onClick={() => onSort(columnKey)}
        className={`group inline-flex w-full items-center gap-1 uppercase tracking-inherit transition-colors hover:text-slate-800 focus:outline-none ${
          align === 'right' ? 'ml-auto justify-end text-right' : 'text-left'
        } ${isActive ? 'text-sky-700' : ''}`}
      >
        <span>{label}</span>
        {isActive ? (
          direction === 'asc' ? (
            <ArrowUp className="h-3.5 w-3.5 shrink-0 text-sky-600" />
          ) : (
            <ArrowDown className="h-3.5 w-3.5 shrink-0 text-sky-600" />
          )
        ) : (
          <ArrowUpDown className="h-3 w-3 shrink-0 text-slate-300 transition-colors group-hover:text-slate-500" />
        )}
      </button>
    </th>
  );
}
