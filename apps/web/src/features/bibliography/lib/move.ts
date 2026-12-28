/**
 * Moving a project's own `.bib` entries to the library (ADR-0010).
 *
 * The library is the one register of what the projects cite. A move imports the entries of the
 * project's `.bib` files, uses them in the project (so they reach `pliego.bib`) and takes them out
 * of those files. An entry moves only if it keeps meaning the same under its own key; the rest stay
 * where they are, each with its reason.
 */
import type { ImportItem, ImportResolution } from '@/lib/api-contract';
import { parseBibtex, type ParsedEntry } from './parser';

export const STAY_REASON = {
  /** A value uses an abbreviation (`@string`) defined in the file: outside it, the value is lost. */
  MACRO: 'macro',
  /** It inherits from another entry (`crossref`, `xdata`), which must come after it in the same run. */
  CROSSREF: 'crossref',
  /** An earlier entry of the project already has the key. */
  DUPLICATE: 'duplicate',
} as const;
export type StayReason = (typeof STAY_REASON)[keyof typeof STAY_REASON];

export interface SourceFile {
  path: string;
  text: string;
}

/** An entry that can go to the library, with where it sits in its file. */
export interface Candidate {
  path: string;
  key: string;
  start: number;
  end: number;
  text: string;
}

export interface Staying {
  path: string;
  key: string;
  reason: StayReason;
}

export interface MovePlan {
  candidates: Candidate[];
  staying: Staying[];
  /** The candidates as one BibTeX text, for the import preview and the import. */
  payload: string;
}

const MONTHS = new Set(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);
const INHERITS = new Set(['crossref', 'xdata']);

/** Case-insensitive, as BibTeX compares keys. */
export const keyId = (key: string): string => key.toLowerCase();

/** Whether a raw value names an abbreviation other than the standard months. */
function usesMacro(value: string): boolean {
  let bare = value.replace(/"[^"]*"/g, ' ');
  for (let previous = ''; previous !== bare; ) {
    previous = bare;
    bare = bare.replace(/\{[^{}]*\}/g, ' ');
  }
  return (bare.match(/[A-Za-z][\w.:+-]*/g) ?? []).some((name) => !MONTHS.has(name.toLowerCase()));
}

function stayReason(entry: ParsedEntry, seen: ReadonlySet<string>): StayReason | null {
  if (seen.has(keyId(entry.key))) return STAY_REASON.DUPLICATE;
  if (entry.fields.some((f) => INHERITS.has(f.name.toLowerCase()))) return STAY_REASON.CROSSREF;
  if (entry.fields.some((f) => usesMacro(f.value))) return STAY_REASON.MACRO;
  return null;
}

/** Which entries of the project's `.bib` files can move, in file order. Malformed entries are not entries: they stay. */
export function planMove(files: readonly SourceFile[]): MovePlan {
  const candidates: Candidate[] = [];
  const staying: Staying[] = [];
  const seen = new Set<string>();
  for (const { path, text } of files) {
    for (const entry of parseBibtex(text).entries) {
      const reason = stayReason(entry, seen);
      seen.add(keyId(entry.key));
      if (reason) staying.push({ path, key: entry.key, reason });
      else candidates.push({ path, key: entry.key, start: entry.range.start, end: entry.range.end, text: text.slice(entry.range.start, entry.range.end) });
    }
  }
  return { candidates, staying, payload: candidates.length > 0 ? `${candidates.map((c) => c.text).join('\n\n')}\n` : '' };
}

/**
 * The keys (folded) the review sends to the library under the project's own key: new entries,
 * entries the library already has, and conflicts resolved with "replace". A skipped conflict
 * stays in the project: its key means something else in the library.
 */
export function chosenKeys(items: readonly ImportItem[], resolutions: Readonly<Record<string, ImportResolution>>): Set<string> {
  const keys = new Set<string>();
  for (const item of items) {
    if (item.status === 'new' || item.status === 'identical' || (item.status === 'conflict' && !!item.existingId && resolutions[item.citekey] === 'replace')) keys.add(keyId(item.citekey));
  }
  return keys;
}

/**
 * The library references that now stand for the chosen keys: what a preview of the same payload
 * reports as identical once the import is done. A key that is not there was not imported, so it
 * must stay in the project.
 */
export function landedReferences(after: readonly ImportItem[], chosen: ReadonlySet<string>): Map<string, string> {
  const landed = new Map<string, string>();
  for (const item of after) {
    if (item.status === 'identical' && item.existingId && chosen.has(keyId(item.citekey))) landed.set(keyId(item.citekey), item.existingId);
  }
  return landed;
}

export interface Deletion {
  from: number;
  to: number;
}

/**
 * The deletions that take `moved` out of `text`: each entry with the blank space after it, so the
 * entries around it keep their separation. Comments between entries are not whitespace: they stay.
 */
export function removalRanges(text: string, moved: readonly Pick<Candidate, 'start' | 'end'>[]): Deletion[] {
  return [...moved]
    .sort((a, b) => a.start - b.start)
    .map(({ start, end }) => {
      let to = end;
      while (to < text.length && /\s/.test(text[to]!)) to += 1;
      return { from: start, to };
    });
}
