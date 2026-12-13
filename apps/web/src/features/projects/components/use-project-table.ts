import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DataTableEmpty } from '@/components/app/DataTable';
import { usePagination } from '@/components/app/use-pagination';
import type { SortState } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';

export type ProjectViewMode = 'active' | 'workspace' | 'archived' | 'trashed';
export type ProjectSortKey = 'lastOpened' | 'name' | 'path' | 'archivedAt' | 'trashedAt';
/** Saved views of a project table (Ledger tabs). */
export type ProjectTab = 'all' | 'recent' | 'unfiled';

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

const TAB_TEST: Record<ProjectTab, (p: Project, now: number) => boolean> = {
  all: () => true,
  recent: (p, now) => now - Date.parse(p.lastOpenedAt) <= RECENT_MS,
  unfiled: (p) => (p.workspaceIds ?? []).length === 0,
};

function sortValue(p: Project, key: ProjectSortKey): string {
  switch (key) {
    case 'name':
      return p.displayName.toLocaleLowerCase();
    case 'path':
      return p.rootRelativePath;
    case 'archivedAt':
      return p.archivedAt ?? '';
    case 'trashedAt':
      return p.trashedAt ?? '';
    default:
      return p.lastOpenedAt;
  }
}

/** Tab + filter + sort + paging + selection for one project table. */
export function useProjectTableState(projects: readonly Project[] | undefined, defaultSort: SortState<ProjectSortKey>, tabIds: readonly ProjectTab[] = ['all']) {
  const [now] = useState(() => Date.now());
  const [tab, setTab] = useState<ProjectTab>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(defaultSort);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const all = useMemo(() => projects ?? [], [projects]);
  const counts = useMemo(() => Object.fromEntries(tabIds.map((id) => [id, all.filter((p) => TAB_TEST[id](p, now)).length])) as Record<ProjectTab, number>, [all, tabIds, now]);
  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const filtered = all.filter((p) => TAB_TEST[tab](p, now) && (!q || `${p.displayName} ${p.rootRelativePath}`.toLocaleLowerCase().includes(q)));
    const dir = sort.dir === 'asc' ? 1 : -1;
    return filtered.sort((a, b) => sortValue(a, sort.key).localeCompare(sortValue(b, sort.key), undefined, { numeric: true }) * dir);
  }, [all, tab, query, sort, now]);
  const { pageRows, pagination } = usePagination(rows);
  // Selection only ever holds rows that are still listed.
  const visibleSelection = useMemo(() => new Set(rows.filter((p) => selection.has(p.id)).map((p) => p.id)), [rows, selection]);
  return {
    total: all.length,
    tab,
    setTab: (next: ProjectTab) => {
      setTab(next);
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

/** Empty-table copy: the view's own message, or "no match" when a tab or the search hid every row. */
export function useEmptyCopy(total: number, query: string, empty: Omit<DataTableEmpty, 'ghost'>): DataTableEmpty {
  const { t } = useTranslation();
  if (total === 0) return empty;
  return { title: query ? t('views.projects.noMatch', { query }) : t('views.noRowsInTab'), ghost: false };
}
