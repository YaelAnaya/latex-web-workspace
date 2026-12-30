/**
 * What rules can tell about the references of a project (R6-02): cited but not defined, the same
 * work under two keys, and entries without a field their type needs. No judgement, no fixes.
 */
import { plainText } from './format';
import { keyId } from './new-entry';

export interface CheckedEntry {
  key: string;
  type: string;
  title: string | null;
  author: string | null;
  year: string | null;
  doi: string | null;
  /** Fields present, when the source of the entry tells them. */
  fields?: ReadonlySet<string>;
}

export type ReferenceCheck =
  | { kind: 'missing'; key: string }
  | { kind: 'same-work'; key: string; other: string; by: 'doi' | 'title' }
  | { kind: 'incomplete'; key: string; fields: string[] };

/** Each group is satisfied by any of its names. */
const REQUIRED: Record<string, readonly (readonly string[])[]> = {
  article: [['journal', 'journaltitle']],
  inproceedings: [['booktitle']],
  incollection: [['booktitle']],
  book: [['publisher']],
  phdthesis: [['school', 'institution']],
  mastersthesis: [['school', 'institution']],
};
const NO_AUTHOR = new Set(['misc', 'online', 'manual', 'proceedings', 'book', 'collection']);
/** Shorter titles ("Introduction") coincide by chance. */
const TITLE_MIN = 20;

const letters = (text: string | null) => (text ? plainText(text).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') : '');

export function checkReferences(entries: readonly CheckedEntry[], cited: Iterable<string>, known: ReadonlySet<string>): ReferenceCheck[] {
  const out: ReferenceCheck[] = [];
  for (const key of cited) if (!known.has(keyId(key))) out.push({ kind: 'missing', key });

  const seen = new Map<string, CheckedEntry>();
  for (const entry of entries) {
    const doi = entry.doi?.toLowerCase();
    const title = letters(entry.title);
    const marks: ['doi' | 'title', string][] = [];
    if (doi) marks.push(['doi', `doi:${doi}`]);
    if (title.length >= TITLE_MIN) marks.push(['title', `title:${title}`]);
    const match = marks.map(([by, mark]) => ({ by, other: seen.get(mark) })).find((m) => m.other && keyId(m.other.key) !== keyId(entry.key));
    if (match) out.push({ kind: 'same-work', key: entry.key, other: match.other!.key, by: match.by });
    for (const [, mark] of marks) if (!seen.has(mark)) seen.set(mark, entry);
  }

  for (const entry of entries) {
    const absent: string[] = [];
    if (!entry.title) absent.push('title');
    if (!entry.author && !NO_AUTHOR.has(entry.type)) absent.push('author');
    if (!entry.year) absent.push('year');
    for (const names of entry.fields ? (REQUIRED[entry.type] ?? []) : []) if (!names.some((n) => entry.fields!.has(n))) absent.push(names[0]!);
    if (absent.length > 0) out.push({ kind: 'incomplete', key: entry.key, fields: absent });
  }
  return out;
}
