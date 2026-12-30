/** Which library reference a dropped PDF belongs to (ADR-0014). Pure: the PDF's text is read elsewhere. */
import { plainText } from '@/features/bibliography/lib/format';
import type { Reference } from '@/lib/api-contract';
import { fold } from './reference';

export type PdfMatchKind = 'doi' | 'key' | 'title';
export interface PdfMatch {
  referenceId: string;
  /** `doi` and `key` identify the article; `title` is only a suggestion. */
  by: PdfMatchKind;
}

type Candidate = Pick<Reference, 'id' | 'citekey' | 'doi' | 'title'>;

/** Titles shorter than this ("Deep learning") appear in the text of too many articles. */
const TITLE_MIN = 20;

const words = (text: string) => fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** File name without its extension or the " (1)" browsers add to a repeated download. */
const stem = (fileName: string) => fileName.replace(/\.pdf$/i, '').replace(/ ?\(\d+\)$/, '').trim();

/** The DOI as a whole: `10.1/ab` is not in `10.1/abc` nor in `10.1/ab.2`, but a final full stop is fine. */
function mentionsDoi(text: string, doi: string): boolean {
  for (let at = text.indexOf(doi); at >= 0; at = text.indexOf(doi, at + 1)) {
    if (!/^(?:\w|[-./();:]+\w)/.test(text.slice(at + doi.length, at + doi.length + 8))) return true;
  }
  return false;
}

const only = <T>(items: readonly T[]): T | null => (items.length === 1 ? items[0]! : null);

/** `text`: the first page and the document's own metadata. An ambiguous clue is no clue. */
export function matchPdf(fileName: string, text: string, references: readonly Candidate[]): PdfMatch | null {
  const lower = text.toLowerCase();
  const byDoi = only(references.filter((r) => r.doi && mentionsDoi(lower, r.doi.toLowerCase())));
  if (byDoi) return { referenceId: byDoi.id, by: 'doi' };

  const name = stem(fileName);
  const byKey = references.find((r) => r.citekey.toLowerCase() === name.toLowerCase());
  if (byKey) return { referenceId: byKey.id, by: 'key' };

  const page = words(text);
  const nameWords = words(name);
  const titled = references.filter((r) => {
    const title = r.title ? words(plainText(r.title)) : '';
    // Publishers name the file after the title, sometimes cut short.
    return title.length >= TITLE_MIN && (page.includes(title) || (nameWords.length >= TITLE_MIN && title.startsWith(nameWords)));
  });
  const byTitle = only(titled);
  return byTitle && { referenceId: byTitle.id, by: 'title' };
}
