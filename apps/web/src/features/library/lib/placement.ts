/**
 * Where a looked-up citation stands against the library (ADR-0009).
 *
 * The library is the one register of articles for every project, so a citation that comes from a
 * link must neither register an article twice nor take the key of a different one. The server's
 * import preview says whether the key or the DOI is known; this module turns that into a decision:
 * the article is already there, or it is new under a key nobody uses.
 */
import { parseBibtex } from '@/features/bibliography/lib/parser';
import type { ImportItem, Reference } from '@/lib/api-contract';
import { fold } from './reference';

export interface EntryInfo {
  citekey: string;
  entryType: string;
  /** Normalised like the server does: lowercase, without the doi.org or `doi:` prefix. */
  doi: string | null;
  author: string | null;
  title: string | null;
  year: string | null;
}

export function normalizeDoi(value: string | null | undefined): string | null {
  const doi = (value ?? '')
    .trim()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)\s*/i, '')
    .trim()
    .toLowerCase();
  return doi || null;
}

/** What the text says, when it is exactly one well-formed entry. */
export function entryInfo(bibtex: string): EntryInfo | null {
  const { entries, warnings } = parseBibtex(bibtex);
  const entry = entries[0];
  if (entries.length !== 1 || warnings.length > 0 || !entry) return null;
  const get = (name: string) => entry.fields.find((f) => f.name.toLowerCase() === name)?.plain.trim() || null;
  return { citekey: entry.key, entryType: entry.type.toLowerCase(), doi: normalizeDoi(get('doi')), author: get('author') ?? get('editor'), title: get('title'), year: get('year') ?? get('date') };
}

/** The keys of a BibTeX text, each with the DOI of its entry (folded key → DOI). */
export function keysOf(bibtex: string): Map<string, string | null> {
  const keys = new Map<string, string | null>();
  if (!bibtex.trim()) return keys;
  for (const entry of parseBibtex(bibtex).entries) keys.set(fold(entry.key), normalizeDoi(entry.fields.find((f) => f.name.toLowerCase() === 'doi')?.plain));
  return keys;
}

/** The same entry under another key. */
export function withKey(bibtex: string, key: string): string {
  return bibtex.replace(/^(\s*@\w+\s*[{(]\s*)[^,\s]*/, `$1${key}`);
}

const letters = (text: string | null | undefined) => fold(text ?? '').replace(/[^a-z0-9]/g, '');

/** Same work, judged by title when the library's reference carries no DOI to compare. */
function sameTitle(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = letters(a);
  return left.length > 0 && left === letters(b);
}

/** `he2016deep`, then `he2016deepb`, `he2016deepc`… */
const SUFFIXES = ['', ...'bcdefghijklmnopqrstuvwxyz'];

export type Placement =
  /** Not in the library: `bibtex` carries a key nobody uses. */
  | { kind: 'new'; bibtex: string; citekey: string }
  /**
   * The article is already registered as `reference`. `match` says how it was recognised: the same
   * entry, the same DOI, or (the reference has no DOI) the same key and title.
   */
  | { kind: 'existing'; bibtex: string; reference: Reference; match: 'identical' | 'doi' | 'title' };

/** What the library answers; `classify` is the import preview of one entry. */
export interface LibraryLookup {
  classify(bibtex: string, signal?: AbortSignal): Promise<ImportItem | undefined>;
  reference(id: string, signal?: AbortSignal): Promise<Reference>;
}

/**
 * Places one looked-up entry. `taken` holds the keys of the entries it will travel with (folded key
 * → DOI): a key used there by another article is avoided as well, and the placed key is added.
 * Text that is not one well-formed entry is returned as it came: the import preview reports it.
 */
export async function placeEntry(bibtex: string, library: LibraryLookup, taken: Map<string, string | null> = new Map(), signal?: AbortSignal): Promise<Placement> {
  const info = entryInfo(bibtex);
  if (!info) return { kind: 'new', bibtex, citekey: '' };
  const settle = (text: string, citekey: string): Placement => {
    taken.set(fold(citekey), info.doi);
    return { kind: 'new', bibtex: text, citekey };
  };

  for (const suffix of SUFFIXES) {
    const citekey = `${info.citekey}${suffix}`;
    const text = suffix ? withKey(bibtex, citekey) : bibtex;
    const companion = taken.get(fold(citekey));
    if (companion !== undefined) {
      // The same article twice in one batch keeps its key: the preview reports the repeat.
      if (info.doi !== null && companion === info.doi) return { kind: 'new', bibtex: text, citekey };
      continue;
    }
    const item = await library.classify(text, signal);
    if (!item || item.status === 'new' || !item.existingId) return settle(text, citekey);
    const reference = await library.reference(item.existingId, signal);
    if (item.status === 'identical') return { kind: 'existing', bibtex: text, reference, match: 'identical' };
    const known = normalizeDoi(reference.doi);
    if (item.reason === 'doi' || (info.doi !== null && known === info.doi)) return { kind: 'existing', bibtex: text, reference, match: 'doi' };
    if (known === null && sameTitle(reference.title, info.title)) return { kind: 'existing', bibtex: text, reference, match: 'title' };
    // The key belongs to another article: try the next one.
  }
  // Every suffix is taken: the entry keeps its key and the preview shows the conflict.
  return { kind: 'new', bibtex, citekey: info.citekey };
}
