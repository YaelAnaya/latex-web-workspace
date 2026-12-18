/**
 * Merges the server index (saved disk content) with live parses of dirty `.bib` buffers.
 * A buffer parse replaces everything the server knows about that path.
 *
 * Entries of the generated `pliego.bib` (`source: 'library'`, ADR-0007 §3) are kept apart from the
 * project's own `.bib` entries: a key in both is a `library-conflict`, not a duplicate.
 */
import { keyId } from './new-entry';
import type { ParseResult, Span } from './parser';

export interface BibRecord {
  key: string;
  type: string;
  author: string | null;
  title: string | null;
  year: string | null;
  /** Journal / booktitle / publisher / school. Only known for live buffer parses (the server index does not carry it yet). */
  venue?: string | null;
  path: string;
  range: Span;
  keyRange: Span;
  /** Comes from an unsaved editor buffer. */
  live: boolean;
  /** `library` for entries of the generated `pliego.bib`. */
  source: BibSource;
}

export const BIB_SOURCE = { PROJECT: 'project', LIBRARY: 'library' } as const;
export type BibSource = (typeof BIB_SOURCE)[keyof typeof BIB_SOURCE];

/** `library-conflict` (a key in both a project `.bib` and the generated `pliego.bib`) comes from the server only. */
export const ISSUE_KIND = { DUPLICATE: 'duplicate-key', LIBRARY_CONFLICT: 'library-conflict', MALFORMED: 'malformed', UNREADABLE: 'unreadable' } as const;
export type IssueKind = (typeof ISSUE_KIND)[keyof typeof ISSUE_KIND];

export interface BibIssue {
  kind: IssueKind;
  /** Server text (English); the UI prefers an i18n message for `kind`/`reason`. */
  message: string;
  reason: string | null;
  path: string;
  range: Span | null;
  line: number | null;
  key: string | null;
}

export interface ServerIndex {
  entries: readonly BibRecord[];
  warnings: readonly BibIssue[];
  /** Every indexed `.bib` path of the project's own (not the generated `pliego.bib`). */
  files: readonly string[];
  /** Indexed generated files (`pliego.bib`). */
  libraryFiles?: readonly string[];
}

export interface MergedBibliography {
  /** Entries of the project's own `.bib` files. */
  records: BibRecord[];
  /** Entries of the generated `pliego.bib` (the library references the project uses, as on disk). */
  libraryRecords: BibRecord[];
  issues: BibIssue[];
  /** The project's own `.bib` paths (targets for a new entry; never `pliego.bib`). */
  files: string[];
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Where a work appeared, in order of preference. */
const VENUE_FIELDS = ['journal', 'journaltitle', 'booktitle', 'publisher', 'school', 'institution'] as const;

export function recordsFromParse(path: string, result: ParseResult, source: BibSource = BIB_SOURCE.PROJECT): BibRecord[] {
  return result.entries.map((entry) => {
    const plain = (name: string) => entry.fields.find((f) => f.name === name)?.plain || null;
    return {
      key: entry.key,
      type: entry.type,
      author: plain('author'),
      title: plain('title'),
      year: plain('year') ?? plain('date'),
      venue: VENUE_FIELDS.map(plain).find(Boolean) ?? null,
      path,
      range: entry.range,
      keyRange: entry.keyRange,
      live: true,
      source,
    };
  });
}

export function duplicateIssues(records: readonly BibRecord[]): BibIssue[] {
  const ordered = records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => collator.compare(a.record.path, b.record.path) || a.index - b.index);
  const first = new Map<string, BibRecord>();
  const issues: BibIssue[] = [];
  for (const { record } of ordered) {
    const original = first.get(keyId(record.key));
    if (!original) {
      first.set(keyId(record.key), record);
      continue;
    }
    const where = original.path === record.path ? 'the same file' : original.path;
    issues.push({
      kind: ISSUE_KIND.DUPLICATE,
      message: `Duplicate key '${record.key}' (first defined in ${where})`,
      reason: original.path === record.path ? null : original.path,
      path: record.path,
      range: record.keyRange,
      line: null,
      key: record.key,
    });
  }
  return issues;
}

/** A project entry whose key is also in `pliego.bib`: BibTeX would see the key twice. */
export function libraryConflictIssues(records: readonly BibRecord[], libraryRecords: readonly BibRecord[]): BibIssue[] {
  const library = new Map(libraryRecords.map((r) => [keyId(r.key), r] as const));
  return records.flatMap((record) => {
    const other = library.get(keyId(record.key));
    if (!other) return [];
    return [
      {
        kind: ISSUE_KIND.LIBRARY_CONFLICT,
        message: `Key '${record.key}' is also defined in ${other.path} (library)`,
        reason: other.path,
        path: record.path,
        range: record.keyRange,
        line: null,
        key: record.key,
      },
    ];
  });
}

export function mergeBibliography(server: ServerIndex | undefined, buffers: ReadonlyMap<string, ParseResult>): MergedBibliography {
  const libraryFiles = new Set(server?.libraryFiles ?? []);
  const isLibrary = (path: string) => libraryFiles.has(path);
  const saved = (server?.entries ?? []).filter((e) => !buffers.has(e.path));
  const records: BibRecord[] = saved.filter((e) => e.source !== BIB_SOURCE.LIBRARY && !isLibrary(e.path));
  const libraryRecords: BibRecord[] = saved.filter((e) => e.source === BIB_SOURCE.LIBRARY || isLibrary(e.path));
  // Key clashes (duplicates among the project's files, conflicts with pliego.bib) are recomputed
  // below over saved + live entries, so an edit in a buffer updates them at once.
  const issues: BibIssue[] = (server?.warnings ?? []).filter(
    (w) => w.kind !== ISSUE_KIND.DUPLICATE && w.kind !== ISSUE_KIND.LIBRARY_CONFLICT && !buffers.has(w.path),
  );
  const files = new Set((server?.files ?? []).filter((path) => !isLibrary(path)));
  for (const [path, result] of buffers) {
    const library = isLibrary(path);
    if (!library) files.add(path);
    (library ? libraryRecords : records).push(...recordsFromParse(path, result, library ? BIB_SOURCE.LIBRARY : BIB_SOURCE.PROJECT));
    for (const warning of result.warnings) {
      issues.push({
        kind: ISSUE_KIND.MALFORMED,
        message: warning.code,
        reason: warning.code,
        path,
        range: warning.range,
        line: warning.line,
        key: null,
      });
    }
  }
  issues.push(...duplicateIssues(records), ...libraryConflictIssues(records, libraryRecords));
  return { records, libraryRecords, issues, files: [...files].sort(collator.compare) };
}

/** Case-insensitive AND of terms over key/author/title/year/type, like the server. */
export function filterRecords(records: readonly BibRecord[], query: string): BibRecord[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...records];
  return records.filter((r) => {
    const haystack = [r.key, r.author, r.title, r.year, r.type].filter(Boolean).join(' ').toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export function sortRecords(records: readonly BibRecord[]): BibRecord[] {
  return [...records].sort((a, b) => a.key.toLowerCase().localeCompare(b.key.toLowerCase()) || a.path.localeCompare(b.path) || a.range.start - b.range.start);
}
