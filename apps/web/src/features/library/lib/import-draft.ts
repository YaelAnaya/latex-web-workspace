/**
 * What the import dialog holds before anything reaches the library: one row per pasted link or
 * BibTeX entry. Pure helpers; the state lives in `use-import-draft.ts`.
 *
 * Every entry travels in one BibTeX text (`draftBibtex`): the server previews it as a whole and
 * imports it in one all-or-nothing request. Rows are matched back to the preview by key, in order,
 * so removing a row is removing its entry from that text.
 */
import { parseBibtex } from '@/features/bibliography/lib/parser';
import type { ImportItem, ImportPreview, ImportResolution, ImportWarning, Reference } from '@/lib/api-contract';
import type { LinkErrorCode } from './link-resolver';
import { entryInfo, type EntryInfo } from './placement';
import { fold } from './reference';

/** Why a row cannot be imported, beyond what the link lookup reports. */
export type DraftFailureCode = LinkErrorCode | 'malformed' | 'no-entries' | 'too-large' | 'read-failed' | 'too-many';

export type DraftRow =
  /** A link being looked up. */
  | { uid: string; kind: 'pending'; input: string }
  /** A link or text that gave nothing to import. `line` for malformed BibTeX, `input` names the link or file. */
  | { uid: string; kind: 'failure'; input: string; code: DraftFailureCode; line?: number }
  /** A link whose article the library already has (same entry or DOI): named, never imported. */
  | { uid: string; kind: 'known'; input: string; reference: Reference }
  /** One BibTeX entry, from a link or pasted. Its status comes from the server's preview. */
  | { uid: string; kind: 'entry'; bibtex: string; citekey: string; info: EntryInfo | null };

export type EntryRow = Extract<DraftRow, { kind: 'entry' }>;

/** Text that holds at least one BibTeX entry, as opposed to links. */
export const isBibtex = (text: string) => /@\w+\s*[{(]/.test(text);

/** The entries of a BibTeX text, each as its own text, and the lines of the ones that are malformed. */
export function splitBibtex(text: string): { entries: string[]; malformed: number[] } {
  const { entries, warnings } = parseBibtex(text);
  return {
    entries: entries.map((entry) => text.slice(entry.range.start, entry.range.end)),
    malformed: [...new Set(warnings.map((w) => w.line))],
  };
}

export function entryRow(uid: string, bibtex: string): EntryRow {
  const info = entryInfo(bibtex);
  return { uid, kind: 'entry', bibtex, citekey: info?.citekey ?? /@\w+\s*[{(]\s*([^,\s]*)/.exec(bibtex)?.[1] ?? '', info };
}

/** The one BibTeX text the preview and the import receive. */
export const draftBibtex = (rows: readonly DraftRow[]) =>
  rows
    .filter((r): r is EntryRow => r.kind === 'entry')
    .map((r) => r.bibtex.trim())
    .join('\n\n');

export interface RowPreview {
  item?: ImportItem;
  /** What the server said about an entry it does not import (too large, repeated key). */
  warning?: ImportWarning;
}

/**
 * The preview of each entry row. The server lists the entries in text order, so the n-th row with a
 * key gets the n-th item with that key (keys compared folded, like the server does).
 */
export function matchPreview(rows: readonly DraftRow[], preview: ImportPreview | undefined): Map<string, RowPreview> {
  const out = new Map<string, RowPreview>();
  if (!preview) return out;
  const items = new Map<string, ImportItem[]>();
  for (const item of preview.items) items.set(fold(item.citekey), [...(items.get(fold(item.citekey)) ?? []), item]);
  const seen = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== 'entry') continue;
    const key = fold(row.citekey);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const item = items.get(key)?.[n];
    const warning = item ? undefined : preview.warnings.find((w) => w.key != null && fold(w.key) === key);
    out.set(row.uid, { item, warning });
  }
  return out;
}

/** A conflict the user can resolve: it names the library reference it would replace. */
export const resolvable = (item: ImportItem | undefined): item is ImportItem => item?.status === 'conflict' && !!item.existingId;

/**
 * What an applied import left in the library, so it can be used in a project: the references that
 * were already there (identical, replaced, the same DOI under another key, or named by a link) by
 * id, and the new ones by key, since the import result does not name them.
 */
export interface Imported {
  ids: string[];
  keys: string[];
}

export function importedReferences(preview: ImportPreview, resolutions: Record<string, ImportResolution>, known: readonly Reference[] = []): Imported {
  const ids = new Set(known.map((r) => r.id));
  const keys: string[] = [];
  for (const item of preview.items) {
    if (item.status === 'new') keys.push(item.citekey);
    else if (item.existingId && (item.status === 'identical' || resolutions[item.citekey] === 'replace' || item.reason === 'doi')) ids.add(item.existingId);
  }
  return { ids: [...ids], keys };
}

/** "Kingma, Ba" — surnames, three at most before "et al.". */
export function shortAuthors(author: string | null | undefined): string {
  if (!author) return '';
  const names = author
    .split(/\s+and\s+/i)
    .map((n) => (n.includes(',') ? n.split(',')[0]! : (n.trim().split(/\s+/).pop() ?? '')).trim())
    .filter(Boolean);
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} et al.` : names.join(', ');
}
