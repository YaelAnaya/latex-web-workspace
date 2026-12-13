import { useMemo, useState } from 'react';
import type { SortState } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';

export type ProjectViewMode = 'active' | 'workspace' | 'archived' | 'trashed';
export type ProjectSortKey = 'lastOpened' | 'name' | 'path' | 'archivedAt' | 'trashedAt';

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

/** Filter + sort + selection for one project table. */
export function useProjectTableState(projects: readonly Project[] | undefined, defaultSort: SortState<ProjectSortKey>) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(defaultSort);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const filtered = (projects ?? []).filter((p) => !q || `${p.displayName} ${p.rootRelativePath}`.toLocaleLowerCase().includes(q));
    const dir = sort.dir === 'asc' ? 1 : -1;
    return filtered.sort((a, b) => sortValue(a, sort.key).localeCompare(sortValue(b, sort.key), undefined, { numeric: true }) * dir);
  }, [projects, query, sort]);
  // Selection only ever holds rows that are still listed.
  const visibleSelection = useMemo(() => new Set(rows.filter((p) => selection.has(p.id)).map((p) => p.id)), [rows, selection]);
  return { query, setQuery, sort, setSort, rows, selection: visibleSelection, setSelection };
}

