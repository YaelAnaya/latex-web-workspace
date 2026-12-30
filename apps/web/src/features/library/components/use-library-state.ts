import { getRouteApi } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { usePagination } from '@/components/app/use-pagination';
import type { SortState } from '@/features/shell/ViewHeader';
import { useLibrary, useReferenceProposals, type ProposalStatus } from '../api';
import { listRows, NO_FILTERS, proposalRow, referenceRow, type LibraryRow, type LibrarySortKey, type ListField, type ReferenceRow, type Years } from '../lib/library-row';
import { readPlace, writePlace, type LibraryView } from '../lib/library-search';
import { collectionTree } from '../lib/organise';
import { useCollections } from '../organise-api';
import { useEntryType } from '../use-entry-type';

const route = getRouteApi('/app/shell/library');

const IN_VIEW: Record<Exclude<LibraryView, 'proposals'>, (r: ReferenceRow) => boolean> = {
  all: () => true,
  favorites: (r) => r.reference.favorite,
  used: (r) => r.projects.length > 0,
  unused: (r) => r.projects.length === 0,
  noPdf: (r) => !r.reference.file,
};

/** View, search, filters, sort, page, selection and open row of the library page. */
export function useLibraryState() {
  const typeLabel = useEntryType();
  const library = useLibrary();
  const collections = useCollections();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const [place] = useState(() => readPlace(search));
  const [status, setStatusRaw] = useState<ProposalStatus>(place.status);
  const pending = useReferenceProposals('pending');
  const proposals = useReferenceProposals(status);
  const [view, setViewRaw] = useState<LibraryView>(place.view);
  const [query, setQuery] = useState(place.query);
  const [filters, setFilters] = useState(place.filters);
  const [sort, setSort] = useState<SortState<LibrarySortKey>>({ key: 'key', dir: 'asc' });
  const [picked, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [openId, setOpen] = useState<string | null>(null);
  const [now] = useState(() => new Date().getFullYear());

  // The address follows the page, without a history entry per keystroke.
  useEffect(() => {
    const { add, ...shown } = search;
    const next = writePlace({ view, status, query, filters });
    if (JSON.stringify(writePlace(readPlace(shown))) !== JSON.stringify(next)) void navigate({ search: { ...(add !== undefined && { add }), ...next }, replace: true });
  }, [search, navigate, view, status, query, filters]);

  const tree = useMemo(() => new Map(collectionTree(collections.data ?? []).map((c) => [c.id, c])), [collections.data]);
  const references = useMemo(() => (library.data ?? []).map((r) => referenceRow(r, typeLabel, tree)), [library.data, typeLabel, tree]);
  const found = useMemo(() => (proposals.data ?? []).map((p) => proposalRow(p, typeLabel)), [proposals.data, typeLabel]);
  const base = useMemo<readonly LibraryRow[]>(() => (view === 'proposals' ? found : references.filter(IN_VIEW[view])), [view, found, references]);
  const { rows, options, years } = useMemo(() => listRows(base, { query, filters, sort, now }), [base, query, filters, sort, now]);
  const { pageRows, pagination } = usePagination(rows);
  // Selection only ever holds rows that are still listed.
  const selected = useMemo(() => rows.filter((r) => picked.has(r.id)), [rows, picked]);
  const selection = useMemo(() => new Set(selected.map((r) => r.id)), [selected]);
  // A filter does not close the row being read.
  const open = base.find((r) => r.id === openId) ?? null;

  const active = {
    fields: (Object.keys(filters.values) as ListField[]).filter((f) => filters.values[f].size > 0),
    years: filters.years !== null,
    status: view === 'proposals' && status !== 'pending',
  };

  return {
    library,
    proposals,
    /** Some reference has a tag: the table shows that column. */
    tagged: references.some((r) => r.reference.tags.length > 0),
    pendingCount: pending.data?.length ?? 0,
    view,
    /** The pane stays as it was: closed, or open on a row of the new view. */
    setView: (next: LibraryView) => {
      const list: readonly LibraryRow[] = next === 'proposals' ? (pending.data ?? []).map((p) => proposalRow(p, typeLabel)) : references.filter(IN_VIEW[next]);
      if (open && !list.some((r) => r.id === open.id)) setOpen(listRows(list, { query, filters: NO_FILTERS, sort, now }).rows[0]?.id ?? null);
      setViewRaw(next);
      setStatusRaw('pending');
      setFilters(NO_FILTERS);
      setSelection(new Set());
    },
    viewCount: (v: LibraryView) => (v === 'proposals' ? (pending.data?.length ?? 0) : references.filter(IN_VIEW[v]).length),
    status,
    /** Another list has other values: what was chosen in this one does not carry over. */
    setStatus: (next: ProposalStatus) => {
      setStatusRaw(next);
      setFilters(NO_FILTERS);
      setSelection(new Set());
      setOpen(null);
    },
    query,
    setQuery,
    filters,
    options,
    years,
    now,
    toggleValue: (field: ListField, value: string) => {
      const next = new Set(filters.values[field]);
      if (!next.delete(value)) next.add(value);
      setFilters({ ...filters, values: { ...filters.values, [field]: next } });
    },
    setYears: (next: Years | null) => setFilters({ ...filters, years: next }),
    active,
    activeCount: active.fields.length + Number(active.years) + Number(active.status),
    clearFilters: () => {
      setFilters(NO_FILTERS);
      setStatusRaw('pending');
    },
    sort,
    setSort,
    total: base.length,
    rows,
    pageRows,
    pagination,
    selected,
    selection,
    setSelection,
    open,
    setOpen,
  };
}
export type LibraryState = ReturnType<typeof useLibraryState>;
