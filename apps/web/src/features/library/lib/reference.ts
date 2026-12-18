/** Client-side helpers for library references: BibTeX text, search, display. */
import { plainText } from '@/features/bibliography/lib/format';
import type { Reference } from '@/lib/api-contract';

/** The entry as the server serializes it (`@type{key,\n  name = value,\n}`), so editing starts from the stored text. */
export function referenceBibtex(ref: Pick<Reference, 'entryType' | 'citekey' | 'fields'>): string {
  return [`@${ref.entryType}{${ref.citekey},`, ...ref.fields.map((f) => `  ${f.name} = ${f.value},`), '}'].join('\n') + '\n';
}

/** Lowercase without diacritics, like the server's `lws_fold`. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** AND of terms over citekey, author, title, year, type and DOI (accents and case ignored). */
export function filterReferences<T extends Pick<Reference, 'citekey' | 'author' | 'title' | 'year' | 'entryType' | 'doi'>>(refs: readonly T[], query: string): T[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...refs];
  return refs.filter((r) => {
    const haystack = fold([r.citekey, r.author ? plainText(r.author) : '', r.title ? plainText(r.title) : '', r.year, r.entryType, r.doi].filter(Boolean).join(' '));
    return terms.every((term) => haystack.includes(term));
  });
}

export const keyId = (key: string) => key.toLowerCase();
