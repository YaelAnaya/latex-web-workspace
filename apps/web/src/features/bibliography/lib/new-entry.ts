/**
 * New-entry model: validation and BibTeX text generation for the "New entry" dialog (FR-11).
 * The generated text is a LOCALIZED insertion: the target file is never reserialized.
 */
import { bracesBalanced, escapeBibtexText } from './escape';

export const ENTRY_TYPE = { ARTICLE: 'article', BOOK: 'book' } as const;
export type EntryType = (typeof ENTRY_TYPE)[keyof typeof ENTRY_TYPE];
export const ENTRY_TYPES: readonly EntryType[] = [ENTRY_TYPE.ARTICLE, ENTRY_TYPE.BOOK];

export interface FieldSpec {
  name: string;
  required: boolean;
}

export const FIELD_SPECS: Record<EntryType, readonly FieldSpec[]> = {
  article: [
    { name: 'author', required: true },
    { name: 'title', required: true },
    { name: 'journal', required: true },
    { name: 'year', required: true },
    { name: 'volume', required: false },
    { name: 'number', required: false },
    { name: 'pages', required: false },
  ],
  book: [
    { name: 'author', required: true },
    { name: 'title', required: true },
    { name: 'publisher', required: true },
    { name: 'year', required: true },
    { name: 'address', required: false },
    { name: 'edition', required: false },
  ],
};

export interface FieldInput {
  value: string;
  /** Insert the value verbatim (LaTeX markup allowed) instead of escaping it as text. */
  raw: boolean;
}

export interface EntryDraft {
  type: EntryType;
  key: string;
  fields: Readonly<Record<string, FieldInput>>;
}

export const ENTRY_ERROR = {
  KEY_EMPTY: 'keyEmpty',
  KEY_INVALID: 'keyInvalid',
  KEY_DUPLICATE: 'keyDuplicate',
  FIELD_REQUIRED: 'fieldRequired',
  FIELD_UNBALANCED: 'fieldUnbalanced',
} as const;
export type EntryError = (typeof ENTRY_ERROR)[keyof typeof ENTRY_ERROR];

export interface DraftErrors {
  key: EntryError | null;
  fields: Readonly<Record<string, EntryError>>;
}

const KEY_PATTERN = /^[A-Za-z0-9_:.+/-]+$/;
export const MAX_KEY_LENGTH = 128;

/** Case-insensitive, as BibTeX compares keys. */
export const keyId = (key: string): string => key.toLowerCase();

export function emptyDraft(type: EntryType): EntryDraft {
  return { type, key: '', fields: {} };
}

export function validateDraft(draft: EntryDraft, existingKeys: ReadonlySet<string>): DraftErrors {
  const key = draft.key.trim();
  let keyError: EntryError | null = null;
  if (key === '') keyError = ENTRY_ERROR.KEY_EMPTY;
  else if (key.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(key)) keyError = ENTRY_ERROR.KEY_INVALID;
  else if (existingKeys.has(keyId(key))) keyError = ENTRY_ERROR.KEY_DUPLICATE;

  const fields: Record<string, EntryError> = {};
  for (const spec of FIELD_SPECS[draft.type]) {
    const input = draft.fields[spec.name];
    const value = input?.value.trim() ?? '';
    if (value === '') {
      if (spec.required) fields[spec.name] = ENTRY_ERROR.FIELD_REQUIRED;
    } else if (input?.raw && !bracesBalanced(value)) {
      fields[spec.name] = ENTRY_ERROR.FIELD_UNBALANCED;
    }
  }
  return { key: keyError, fields };
}

export const hasErrors = (errors: DraftErrors): boolean => errors.key !== null || Object.keys(errors.fields).length > 0;

/** The `@type{key, …}` text, fields aligned like the fixture; empty optional fields are omitted. */
export function serializeEntry(draft: EntryDraft): string {
  const rows: Array<[string, string]> = [];
  for (const spec of FIELD_SPECS[draft.type]) {
    const input = draft.fields[spec.name];
    const value = input?.value.trim() ?? '';
    if (value === '') continue;
    rows.push([spec.name, input?.raw ? value : escapeBibtexText(value)]);
  }
  const width = rows.reduce((max, [name]) => Math.max(max, name.length), 0);
  const lines = rows.map(([name, value]) => `  ${name.padEnd(width)} = {${value}},`);
  return [`@${draft.type}{${draft.key.trim()},`, ...lines, '}'].join('\n');
}

/** Minimal view of the end of a document, enough to separate the new entry from what precedes. */
export interface DocTail {
  length: number;
  /** Last two characters (fewer if the document is shorter). */
  tail: string;
}

export interface EntryInsertion {
  from: number;
  insert: string;
  /** Offsets of the entry text inside the document after the insertion. */
  entryStart: number;
  entryEnd: number;
}

/** Appends at the end of the document, separated by one blank line; never touches existing text. */
export function planEntryInsertion(doc: DocTail, entryText: string): EntryInsertion {
  let prefix = '';
  if (doc.length > 0) {
    if (doc.tail.endsWith('\n\n')) prefix = '';
    else if (doc.tail.endsWith('\n')) prefix = '\n';
    else prefix = '\n\n';
  }
  const entryStart = doc.length + prefix.length;
  return { from: doc.length, insert: `${prefix}${entryText}\n`, entryStart, entryEnd: entryStart + entryText.length };
}
