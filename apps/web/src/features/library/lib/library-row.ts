/**
 * One shape for what the library page lists, a reference or an agent's proposal, and the pure rules
 * that search, filter and sort it. The page loads every row, so all of it happens in the browser.
 */
import { plainText, surname } from '@/features/bibliography/lib/format';
import { parseBibtex } from '@/features/bibliography/lib/parser';
import type { Reference, ReferenceProposal } from '@/lib/api-contract';
import type { CollectionNode } from './organise';
import { fold, referenceBibtex } from './reference';
import { articleUrl } from './reference-file';

interface RowBase {
  id: string;
  citekey: string;
  title: string | null;
  /** BibTeX list as plain text (`A and B`). */
  authors: string | null;
  year: string | null;
  venue: string | null;
  entryType: string;
  bibtex: string;
  /** Where the article can be read. */
  url: string | null;
  added: string;
  projects: { id: string; displayName: string }[];
  /** Folded text the search box looks in. */
  text: string;
}
export type ReferenceRow = RowBase & { kind: 'reference'; reference: Reference; /** Its collections and the ones they are in: a collection lists what its subcollections hold. */ within: readonly CollectionNode[] };
export type ProposalRow = RowBase & { kind: 'proposal'; proposal: ReferenceProposal };
export type LibraryRow = ReferenceRow | ProposalRow;

const VENUE_FIELDS = ['journal', 'journaltitle', 'booktitle', 'publisher', 'school', 'institution', 'organization'];
const plain = (value: string | null | undefined) => (value ? plainText(value) || null : null);

function venueOf(fields: readonly { name: string; value: string }[]): string | null {
  const field = VENUE_FIELDS.map((name) => fields.find((f) => f.name.toLowerCase() === name)).find(Boolean);
  return plain(field?.value.replace(/^"|"$/g, ''));
}
const searchable = (parts: (string | null | undefined)[]) => fold(parts.filter(Boolean).join(' '));

/** `typeLabel`: the entry type as the page shows it, so that it can be searched too. */
export function referenceRow(r: Reference, typeLabel: (type: string) => string, collections: ReadonlyMap<string, CollectionNode> = new Map()): ReferenceRow {
  const within = [...new Set(r.collections.flatMap((c) => collections.get(c.id)?.lineage ?? []))].map((id) => collections.get(id)!);
  const [title, authors, year, venue] = [plain(r.title), plain(r.author), plain(r.year), venueOf(r.fields)];
  return {
    kind: 'reference', reference: r, within, id: r.id, citekey: r.citekey, title, authors, year, venue, entryType: r.entryType, bibtex: referenceBibtex(r), url: articleUrl(r), added: r.createdAt, projects: r.projects,
    text: searchable([r.citekey, title, authors, year, venue, r.doi, r.entryType, typeLabel(r.entryType), ...within.map((c) => c.name), ...r.tags.map((tag) => tag.name)]),
  };
}
export function proposalRow(p: ReferenceProposal, typeLabel: (type: string) => string): ProposalRow {
  const fields = parseBibtex(p.bibtex).entries[0]?.fields.map((f) => ({ name: f.name, value: f.plain })) ?? [];
  const [title, authors, year, venue] = [plain(p.title), plain(p.author), plain(p.year), venueOf(fields)];
  return {
    kind: 'proposal', proposal: p, id: p.id, citekey: p.citekey, title, authors, year, venue, entryType: p.entryType, bibtex: p.bibtex, url: p.doi ? `https://doi.org/${p.doi}` : (p.sourceUrl ?? null), added: p.createdAt,
    projects: p.projectId ? [{ id: p.projectId, displayName: p.projectName ?? '' }] : [],
    text: searchable([p.citekey, title, authors, year, venue, p.doi, p.entryType, typeLabel(p.entryType), ...(p.keywords ?? [])]),
  };
}

/* ---------- filters ---------- */

/** Filters whose values are listed with their counts. */
export const LIST_FIELDS = ['collection', 'tag', 'reading', 'project', 'type', 'session', 'relevance', 'review', 'fullText'] as const;
export type ListField = (typeof LIST_FIELDS)[number];
export type Years = { op: 'between'; from: number; to: number } | { op: 'last'; n: number };
export interface Filters {
  values: Record<ListField, ReadonlySet<string>>;
  years: Years | null;
}
const NONE: ReadonlySet<string> = new Set();
export const NO_FILTERS: Filters = { values: { collection: NONE, tag: NONE, reading: NONE, project: NONE, type: NONE, session: NONE, relevance: NONE, review: NONE, fullText: NONE }, years: null };

/** Values of a row for a filter; `name` when the data itself says how to call it. */
function valuesOf(row: LibraryRow, field: ListField): { value: string; name?: string | null }[] {
  if (field === 'type') return [{ value: row.entryType }];
  if (field === 'project') return row.projects.map((p) => ({ value: p.id, name: p.displayName }));
  if (row.kind === 'reference') {
    if (field === 'collection') return row.within.map((c) => ({ value: c.id, name: c.path }));
    if (field === 'tag') return row.reference.tags.map((tag) => ({ value: tag.id, name: tag.name }));
    return field === 'reading' ? [{ value: row.reference.readingState }] : [];
  }
  const p = row.proposal;
  switch (field) {
    case 'collection':
      return p.collectionId ? [{ value: p.collectionId, name: p.collectionName }] : [];
    case 'tag':
    case 'reading':
      return [];
    case 'session':
      return p.sessionId ? [{ value: p.sessionId, name: p.sessionName }] : [];
    case 'relevance':
      return p.classification ? [{ value: p.classification, name: p.classification }] : [];
    case 'fullText':
      return p.fullText && p.fullText !== 'unknown' ? [{ value: p.fullText }] : [];
    case 'review':
      return [...(p.match ? [{ value: 'match' }] : []), ...(p.verification === 'pending' ? [{ value: 'unverified' }] : [])];
  }
}
export const yearNumber = (row: LibraryRow) => (row.year && /^\d{4}$/.test(row.year) ? Number(row.year) : null);
export const yearBounds = (years: Years, now: number): [number, number] => (years.op === 'last' ? [now - years.n + 1, now] : [years.from, years.to]);

/* ---------- sort ---------- */

export type LibrarySortKey = 'key' | 'title' | 'authors' | 'year' | 'type' | 'projects' | 'added';
export const LIBRARY_SORT_KEYS: readonly LibrarySortKey[] = ['key', 'title', 'authors', 'year', 'type', 'projects', 'added'];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SORT_VALUE: Record<LibrarySortKey, (r: LibraryRow) => string> = {
  key: (r) => r.citekey,
  title: (r) => r.title ?? '',
  authors: (r) => surname(r.authors?.split(/\s+and\s+/i)[0] ?? ''),
  year: (r) => r.year ?? '',
  type: (r) => r.entryType,
  projects: (r) => (r.kind === 'proposal' ? (r.projects[0]?.displayName ?? '') : String(r.projects.length)),
  added: (r) => r.added,
};

/* ---------- the list ---------- */

export interface FilterOption {
  value: string;
  name?: string | null;
  /** Rows that choosing it would leave, given the search and the other filters. */
  count: number;
}
export interface LibraryQuery {
  query: string;
  filters: Filters;
  sort: { key: LibrarySortKey; dir: 'asc' | 'desc' };
  /** Current year, for "last n years". */
  now: number;
}
export interface LibraryList {
  rows: LibraryRow[];
  /** Only the filters worth offering: some value separates rows, or one is in use. */
  options: Partial<Record<ListField, FilterOption[]>>;
  /** Rows per year given the search and the other filters; null when every row has the same year. */
  years: ReadonlyMap<number, number> | null;
}

export function listRows(base: readonly LibraryRow[], { query, filters, sort, now }: LibraryQuery): LibraryList {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const bounds = filters.years && yearBounds(filters.years, now);
  const passes = (row: LibraryRow, except?: ListField | 'years') => {
    if (except !== 'years' && bounds) {
      const year = yearNumber(row);
      if (year === null || year < bounds[0] || year > bounds[1]) return false;
    }
    return LIST_FIELDS.every((f) => f === except || filters.values[f].size === 0 || valuesOf(row, f).some((v) => filters.values[f].has(v.value)));
  };
  const found = base.filter((row) => terms.every((term) => row.text.includes(term)));

  const options: LibraryList['options'] = {};
  for (const field of LIST_FIELDS) {
    const chosen = filters.values[field];
    const all = new Map<string, FilterOption & { total: number }>([...chosen].map((value) => [value, { value, count: 0, total: 0 }]));
    for (const row of base) {
      for (const { value, name } of valuesOf(row, field)) all.set(value, { value, name, count: 0, total: (all.get(value)?.total ?? 0) + 1 });
    }
    if (chosen.size === 0 && ![...all.values()].some((o) => o.total < base.length)) continue;
    for (const row of found) if (passes(row, field)) for (const { value } of valuesOf(row, field)) all.get(value)!.count += 1;
    options[field] = [...all.values()].map(({ value, name, count }) => ({ value, name, count })).sort((a, b) => collator.compare(a.name ?? a.value, b.name ?? b.value));
  }

  const distinct = new Set(base.map(yearNumber));
  let years: Map<number, number> | null = null;
  if (distinct.size > 1 || filters.years) {
    years = new Map([...distinct].filter((y) => y !== null).map((y) => [y, 0]));
    for (const row of found) {
      const year = yearNumber(row);
      if (year !== null && passes(row, 'years')) years.set(year, years.get(year)! + 1);
    }
  }

  const value = SORT_VALUE[sort.key];
  const dir = sort.dir === 'asc' ? 1 : -1;
  const rows = found.filter((row) => passes(row)).sort((a, b) => (collator.compare(value(a), value(b)) || collator.compare(a.citekey, b.citekey)) * dir);
  return { rows, options, years };
}
