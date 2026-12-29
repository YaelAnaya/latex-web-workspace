/** Static highlighting of a BibTeX text with the editor's own grammar and colours. */
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight';
import { bibtexLanguage } from '@/features/editor/lib/bibtex-language';

export interface Token {
  text: string;
  className: string;
}

const CLASSES = tagHighlighter([
  { tag: [t.tagName, t.macroName, t.propertyName], class: 'bib-command' },
  { tag: t.keyword, class: 'bib-keyword' },
  { tag: t.comment, class: 'bib-comment' },
  { tag: [t.special(t.variableName), t.number], class: 'bib-number' },
  { tag: [t.string, t.atom, t.labelName], class: 'bib-string' },
  { tag: t.special(t.string), class: 'bib-key' },
  { tag: [t.bracket, t.punctuation, t.operator], class: 'bib-punct' },
]);

/** Tokens of each line; joined, they are the text. */
export function highlightBibtex(text: string): Token[][] {
  const lines: Token[][] = [[]];
  const push = (chunk: string, className: string) =>
    chunk.split('\n').forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines.at(-1)!.push({ text: part, className });
    });
  let at = 0;
  highlightTree(bibtexLanguage.parser.parse(text), CLASSES, (from, to, className) => {
    if (from > at) push(text.slice(at, from), '');
    push(text.slice(from, to), className);
    at = to;
  });
  if (at < text.length) push(text.slice(at), '');
  return lines;
}

/** Foldable entries: the line that opens one → the line that closes it. */
export function entryFolds(lines: readonly string[]): Map<number, number> {
  const folds = new Map<number, number>();
  let open: number | null = null;
  lines.forEach((line, i) => {
    if (/^\s*@\w+\s*[{(]/.test(line)) open = i;
    else if (open !== null && /^[})]\s*$/.test(line)) {
      if (i > open + 1) folds.set(open, i);
      open = null;
    }
  });
  return folds;
}

/** What "copy value" takes from a line: a field's value or the citation key. */
export function lineValue(line: string): string | null {
  if (/^\s*@/.test(line)) return /^\s*@\w+\{([^,=]+),\s*$/.exec(line)?.[1] ?? null;
  return /=\s*[{"](.*)[}"]\s*,?\s*$/.exec(line)?.[1] ?? /=\s*([^{},"\s]+)\s*,?\s*$/.exec(line)?.[1] ?? null;
}

/** Columns that a wrapped line hangs by, so that it continues under its value. */
export const hangOf = (line: string) => /^\s*[\w-]+\s*=\s*[{"]?/.exec(line)?.[0].length ?? /^\s*/.exec(line)![0].length + 2;
