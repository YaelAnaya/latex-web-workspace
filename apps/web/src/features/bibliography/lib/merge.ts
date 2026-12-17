/**
 * Merges the server index (saved disk content) with live parses of dirty `.bib` buffers.
 * A buffer parse replaces everything the server knows about that path.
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
}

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
  /** Every indexed `.bib` path. */
  files: readonly string[];
}

export interface MergedBibliography {
  records: BibRecord[];
  issues: BibIssue[];
  files: string[];
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Where a work appeared, in order of preference. */
const VENUE_FIELDS = ['journal', 'journaltitle', 'booktitle', 'publisher', 'school', 'institution'] as const;

export function recordsFromParse(path: string, result: ParseResult): BibRecord[] {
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

export function mergeBibliography(server: ServerIndex | undefined, buffers: ReadonlyMap<string, ParseResult>): MergedBibliography {
  const records: BibRecord[] = (server?.entries ?? []).filter((e) => !buffers.has(e.path));
  // Key clashes are recomputed below over saved + live entries, which also covers the server's
  // library-conflict pairs (reported as duplicates until the editor reference panel lands, ADR-0007 phase 3).
  const issues: BibIssue[] = (server?.warnings ?? []).filter(
    (w) => w.kind !== ISSUE_KIND.DUPLICATE && w.kind !== ISSUE_KIND.LIBRARY_CONFLICT && !buffers.has(w.path),
  );
  const files = new Set(server?.files ?? []);
  for (const [path, result] of buffers) {
    files.add(path);
    records.push(...recordsFromParse(path, result));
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
  issues.push(...duplicateIssues(records));
  return { records, issues, files: [...files].sort(collator.compare) };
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
