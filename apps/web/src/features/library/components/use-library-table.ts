import { useMemo, useState } from 'react';
import { usePagination } from '@/components/app/use-pagination';
import type { SortState } from '@/features/shell/ViewHeader';
import type { Reference } from '@/lib/api-contract';
import { filterReferences, fold } from '../lib/reference';

/** Saved views of the library table (Ledger tabs). */
export type LibraryTab = 'all' | 'used' | 'unused' | 'noPdf';
export type LibrarySortKey = 'key' | 'year' | 'title' | 'projects';

export const LIBRARY_TABS: readonly LibraryTab[] = ['all', 'used', 'unused', 'noPdf'];
export const LIBRARY_SORT_KEYS: readonly LibrarySortKey[] = ['key', 'year', 'title', 'projects'];

const TAB_TEST: Record<LibraryTab, (r: Reference) => boolean> = {
  all: () => true,
  used: (r) => r.projectCount > 0,
  unused: (r) => r.projectCount === 0,
  noPdf: (r) => !r.file,
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compare(a: Reference, b: Reference, key: LibrarySortKey): number {
  switch (key) {
    case 'year':
      return collator.compare(a.year ?? '', b.year ?? '');
    case 'title':
      return collator.compare(fold(a.title ?? ''), fold(b.title ?? ''));
    case 'projects':
      return a.projectCount - b.projectCount;
    default:
      return collator.compare(a.citekey, b.citekey);
  }
}

/** Tab + filter + sort + paging + selection for the library table (same model as the project tables). */
export function useLibraryTableState(references: readonly Reference[] | undefined) {
  const [tab, setTabRaw] = useState<LibraryTab>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState<LibrarySortKey>>({ key: 'key', dir: 'asc' });
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const all = useMemo(() => references ?? [], [references]);
  const counts = useMemo(() => Object.fromEntries(LIBRARY_TABS.map((id) => [id, all.filter(TAB_TEST[id]).length])) as Record<LibraryTab, number>, [all]);
  const rows = useMemo(() => {
    const dir = sort.dir === 'asc' ? 1 : -1;
    return filterReferences(all.filter(TAB_TEST[tab]), query).sort((a, b) => (compare(a, b, sort.key) || collator.compare(a.citekey, b.citekey)) * dir);
  }, [all, tab, query, sort]);
  const { pageRows, pagination } = usePagination(rows);
  // Selection only ever holds rows that are still listed.
  const visibleSelection = useMemo(() => new Set(rows.filter((r) => selection.has(r.id)).map((r) => r.id)), [rows, selection]);
  return {
    total: all.length,
    tab,
    setTab: (next: LibraryTab) => {
      setTabRaw(next);
      setSelection(new Set());
    },
    counts,
    query,
    setQuery,
    sort,
    setSort,
    rows,
    pageRows,
    pagination,
    selection: visibleSelection,
    setSelection,
  };
}

export type LibraryTableState = ReturnType<typeof useLibraryTableState>;
