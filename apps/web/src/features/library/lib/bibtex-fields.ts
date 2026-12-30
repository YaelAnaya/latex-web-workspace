/**
 * The fields of one BibTeX entry as a form edits them (R2-01). Only the values that changed are
 * rewritten: the key, the order, the unknown fields and the macros stay as they are in the text.
 */
import { bracesBalanced } from '@/features/bibliography/lib/escape';
import { parseBibtex, type ParsedEntry } from '@/features/bibliography/lib/parser';

export interface FormField {
  name: string;
  /** The value without its outer delimiters, as LaTeX. */
  value: string;
  /** Uses a macro or a concatenation (`jan`, `"a" # b`): shown, and edited only as BibTeX. */
  locked: boolean;
}

const COMMON = ['title', 'author', 'year'];
const BY_TYPE: Record<string, readonly string[]> = {
  article: ['journal', 'volume', 'number', 'pages'],
  inproceedings: ['booktitle', 'pages', 'publisher'],
  conference: ['booktitle', 'pages', 'publisher'],
  incollection: ['booktitle', 'editor', 'publisher', 'pages'],
  book: ['publisher', 'edition'],
  phdthesis: ['school'],
  mastersthesis: ['school'],
  techreport: ['institution', 'number'],
};
/** biblatex names for the same thing: the usual one is not offered next to them. */
const SAME: Record<string, string> = { year: 'date', journal: 'journaltitle', school: 'institution' };
/** Copied as they are: a backslash would break the address. */
const VERBATIM = new Set(['doi', 'url', 'eprint', 'file']);

function only(bibtex: string): ParsedEntry | null {
  const { entries, warnings } = parseBibtex(bibtex);
  return entries.length === 1 && warnings.length === 0 ? entries[0]! : null;
}

/** The inside of a value that is one group or one number; null when it is anything else. */
function inner(raw: string): string | null {
  if (/^\d+$/.test(raw)) return raw;
  const body = raw.slice(1, -1);
  if (raw.startsWith('{') && raw.endsWith('}') && bracesBalanced(body)) return body;
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length > 1 && bracesBalanced(body) && !/"/.test(body.replace(/\{[^{}]*\}/g, ''))) return body;
  return null;
}

/** The usual fields of the entry's type, filled or not, and then the others it has. Null: not one well-formed entry. */
export function formFields(bibtex: string): FormField[] | null {
  const entry = only(bibtex);
  if (!entry) return null;
  const present = new Map(entry.fields.map((f) => [f.name, f]));
  const usual = [...COMMON, ...(BY_TYPE[entry.type] ?? []), 'doi', 'url'].filter((name) => present.has(name) || !present.has(SAME[name] ?? ''));
  return [...new Set([...usual, ...present.keys()])].map((name) => {
    const raw = present.get(name)?.value;
    const value = raw === undefined ? '' : inner(raw);
    return { name, value: (value ?? raw!).replace(/\s+/g, ' ').trim(), locked: value === null };
  });
}

/** `%`, `&` and `#` typed without a backslash would break the document; the rest is the user's LaTeX. */
const escapeBare = (value: string) => value.replace(/(^|[^\\])([%&#])/g, '$1\\$2').replace(/(^|[^\\])([%&#])/g, '$1\\$2');

/** The entry with those values; an empty one removes its field. Null when a value has unpaired braces. */
export function applyFields(bibtex: string, changes: Readonly<Record<string, string>>): string | null {
  const entry = only(bibtex);
  if (!entry) return null;
  const edits: { start: number; end: number; text: string }[] = [];
  const added: string[] = [];
  for (const [name, typed] of Object.entries(changes)) {
    const value = VERBATIM.has(name) ? typed.trim() : escapeBare(typed.replace(/\s+/g, ' ').trim());
    if (!bracesBalanced(value) || /\\$/.test(value)) return null;
    const same = entry.fields.filter((f) => f.name === name);
    if (value === '') {
      for (const f of same) {
        // Its line goes with it: the indentation before and the comma after.
        const start = bibtex.slice(0, f.range.start).search(/\s*$/);
        const comma = /^\s*,/.exec(bibtex.slice(f.range.end));
        edits.push({ start, end: f.range.end + (comma?.[0].length ?? 0), text: '' });
      }
    } else if (same[0]) edits.push({ ...same[0].valueRange, text: `{${value}}` });
    else added.push(`  ${name} = {${value}},`);
  }
  if (added.length > 0) {
    const close = entry.range.end - 1;
    const body = bibtex.slice(0, close).trimEnd();
    edits.push({ start: body.length, end: close, text: `${body.endsWith(',') ? '' : ','}\n${added.join('\n')}\n` });
  }
  return edits.sort((a, b) => b.start - a.start).reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), bibtex);
}
