import { useEffect, useMemo, useState } from 'react';

export type SortDir = 'asc' | 'desc';
type Value = string | number | null;

export interface Sorting {
  key: string;
  dir: SortDir;
  toggle: (key: string) => void;
  setDir: (dir: SortDir) => void;
  setKey: (key: string) => void;
}

/**
 * Click-to-sort for a list held in memory. `accessors` says what to compare for each column key.
 * Numbers compare as numbers, text compares naturally (PO-2 before PO-10), and empty values always sort last.
 */
export function useSort<T>(
  rows: T[],
  accessors: Record<string, (row: T) => Value>,
  initial: { key: string; dir: SortDir },
  /** When given, the chosen column and direction are remembered in this browser, so they survive navigating away and a refresh. */
  storageKey?: string,
) {
  const [state, setState] = useState(() => {
    if (!storageKey) return initial;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      // only trust a saved choice that still names a real column and a valid direction
      if (saved && saved.key in accessors && (saved.dir === 'asc' || saved.dir === 'desc')) return { key: saved.key as string, dir: saved.dir as SortDir };
    } catch {
      // storage unavailable or unreadable: just use the default
    }
    return initial;
  });

  useEffect(() => {
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      // private window or blocked storage: the sort still works, it just is not remembered
    }
  }, [storageKey, state]);

  const sorted = useMemo(() => {
    const get = accessors[state.key];
    if (!get) return rows;
    const sign = state.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
      return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }) * sign;
    });
    // the accessors are fixed per page, so only the data and the chosen column matter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, state]);

  const sorting: Sorting = {
    key: state.key,
    dir: state.dir,
    // a new column starts ascending; clicking the same column flips the direction
    toggle: (key) => setState((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' })),
    setDir: (dir) => setState((s) => ({ ...s, dir })),
    // picking a different column starts ascending, the same as clicking its header
    setKey: (key) => setState((s) => ({ key, dir: s.key === key ? s.dir : 'asc' })),
  };
  return { sorted, sorting };
}

/** A table header cell that sorts its column when clicked and shows the current direction. */
export function SortTh({ label, k, sorting, align }: { label: string; k: string; sorting: Sorting; align?: 'right' }) {
  const active = sorting.key === k;
  return (
    <th style={align ? { textAlign: 'right' } : undefined} aria-sort={active ? (sorting.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={`th-sort${active ? ' active' : ''}${align ? ' right' : ''}`} onClick={() => sorting.toggle(k)} title={`Sort by ${label}`}>
        {label}
        <svg className="sort-arrows" width="10" height="14" viewBox="0 0 10 14" aria-hidden="true">
          <path d="M5 1 1.5 5.5h7z" className={active && sorting.dir === 'asc' ? 'on' : ''} />
          <path d="M5 13 1.5 8.5h7z" className={active && sorting.dir === 'desc' ? 'on' : ''} />
        </svg>
      </button>
    </th>
  );
}

/** Phones show rows as cards (no column headers), so sorting moves into a small "Sort by" bar above the list. */
export function SortBar({ sorting, options }: { sorting: Sorting; options: { key: string; label: string }[] }) {
  return (
    <div className="sort-bar">
      <label htmlFor="sort-by">Sort by</label>
      <select id="sort-by" className="input" value={sorting.key} onChange={(e) => sorting.setKey(e.target.value)}>
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
      <button type="button" className="btn btn-quiet btn-icon" aria-label={sorting.dir === 'asc' ? 'Ascending, switch to descending' : 'Descending, switch to ascending'} onClick={() => sorting.setDir(sorting.dir === 'asc' ? 'desc' : 'asc')}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {sorting.dir === 'asc' ? <path d="M12 19V5M6 11l6-6 6 6" /> : <path d="M12 5v14M6 13l6 6 6-6" />}
        </svg>
      </button>
    </div>
  );
}
