/** The library's view and filters as search parameters, so that a reload or a shared address keeps them. */
import type { ProposalStatus } from '../api';
import { LIST_FIELDS, NO_FILTERS, type Filters, type ListField, type Years } from './library-row';

export const LIBRARY_VIEWS = ['all', 'favorites', 'used', 'unused', 'noPdf', 'proposals'] as const;
export type LibraryView = (typeof LIBRARY_VIEWS)[number];
const STATUSES: readonly ProposalStatus[] = ['pending', 'accepted', 'rejected'];

export type LibrarySearch = {
  /** A URL or DOI: opens the import dialog on that link, the bookmarklet's entry point (ADR-0009). */
  add?: string;
  view?: LibraryView;
  status?: ProposalStatus;
  q?: string;
  /** `2019-2024` or `last-3`. */
  years?: string;
} & Partial<Record<ListField, string[]>>;

const text = (value: unknown, max: number) => {
  // The router reads `?q=2020` as a number.
  const s = typeof value === 'number' ? String(value) : value;
  return typeof s === 'string' && s.trim() && s.length <= max ? s : undefined;
};
const oneOf = <T extends string>(list: readonly T[], value: unknown) => list.find((item) => item === value);

function readYears(value: unknown): Years | null {
  const [, last, from, to] = /^(?:last-(\d{1,3})|(\d{4})-(\d{4}))$/.exec(text(value, 20) ?? '') ?? [];
  if (last) return { op: 'last', n: Number(last) };
  return from && to ? { op: 'between', from: Number(from), to: Number(to) } : null;
}
const writeYears = (years: Years) => (years.op === 'last' ? `last-${years.n}` : `${years.from}-${years.to}`);

export function validateLibrarySearch(search: Record<string, unknown>): LibrarySearch {
  const out: LibrarySearch = {};
  const add = text(search.add, 2000);
  const q = text(search.q, 200);
  const view = oneOf(LIBRARY_VIEWS, search.view);
  const status = oneOf(STATUSES, search.status);
  const years = readYears(search.years);
  if (add) out.add = add;
  if (view) out.view = view;
  if (status) out.status = status;
  if (q) out.q = q;
  if (years) out.years = writeYears(years);
  for (const field of LIST_FIELDS) {
    const raw = search[field];
    const values = (Array.isArray(raw) ? raw : [raw]).map((v) => text(v, 200)).filter((v) => v !== undefined);
    if (values.length > 0) out[field] = values.slice(0, 100);
  }
  return out;
}

export interface LibraryPlace {
  view: LibraryView;
  status: ProposalStatus;
  query: string;
  filters: Filters;
}

export function readPlace(search: LibrarySearch): LibraryPlace {
  const values = { ...NO_FILTERS.values };
  for (const field of LIST_FIELDS) if (search[field]) values[field] = new Set(search[field]);
  return { view: search.view ?? 'all', status: search.status ?? 'pending', query: search.q ?? '', filters: { values, years: readYears(search.years) } };
}

/** Only what differs from the plain library: `/library` stays `/library`. */
export function writePlace({ view, status, query, filters }: LibraryPlace): LibrarySearch {
  const out: LibrarySearch = {};
  if (view !== 'all') out.view = view;
  if (status !== 'pending') out.status = status;
  if (query.trim()) out.q = query;
  if (filters.years) out.years = writeYears(filters.years);
  for (const field of LIST_FIELDS) if (filters.values[field].size > 0) out[field] = [...filters.values[field]];
  return out;
}
