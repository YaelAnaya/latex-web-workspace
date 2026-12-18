import type { Text } from '@codemirror/state';

/**
 * Local, synchronous view of a LaTeX document's structure for the editor
 * breadcrumb and the sticky section header. Independent of the LSP (works
 * offline and for untrusted projects); the Outline panel keeps using
 * texlab's symbols. Comments and verbatim-like environments are skipped.
 */

export const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 } as const;
export type SectionCommand = keyof typeof SECTION_LEVELS;

export interface SectionHeading {
  command: SectionCommand;
  level: number;
  title: string;
  /** Offset of the backslash. */
  from: number;
  /** 1-based line of the heading. */
  line: number;
}

const VERBATIM = new Set(['verbatim', 'Verbatim', 'lstlisting', 'minted', 'comment', 'alltt']);
const TOKEN = /\\(begin|end)\{([^}]*)\}|\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g;

function stripComment(text: string): string {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '%') return text.slice(0, i);
  }
  return text;
}

/** Plain-text title: drops `\cmd` wrappers and braces (`\emph{Hola} mundo` → `Hola mundo`). */
function plainTitle(raw: string): string {
  return raw
    .replace(/\\[A-Za-z@]+\*?\s*/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every sectioning heading, in document order. One pass; headings must fit on one line. */
export function scanHeadings(doc: Text): SectionHeading[] {
  const headings: SectionHeading[] = [];
  let verbatim: string | null = null;
  let lineNumber = 0;
  for (const raw of doc.iterLines()) {
    lineNumber++;
    const lineFrom = doc.line(lineNumber).from;
    const text: string = verbatim ? raw : stripComment(raw);
    for (const m of text.matchAll(TOKEN) as IterableIterator<RegExpExecArray>) {
      if (verbatim) {
        if (m[1] === 'end' && m[2] === verbatim) verbatim = null;
        continue;
      }
      if (m[1] === 'begin' && VERBATIM.has(m[2]!)) verbatim = m[2]!;
      else if (m[3]) {
        const command = m[3] as SectionCommand;
        headings.push({ command, level: SECTION_LEVELS[command], title: plainTitle(m[4] ?? ''), from: lineFrom + (m.index ?? 0), line: lineNumber });
      }
    }
  }
  return headings;
}

/** The heading path that contains `pos` (outermost first): `Resultados › Objetivos`. */
export function sectionPathAt(headings: readonly SectionHeading[], pos: number): SectionHeading[] {
  const path: SectionHeading[] = [];
  for (const heading of headings) {
    if (heading.from > pos) break;
    while (path.length > 0 && path[path.length - 1]!.level >= heading.level) path.pop();
    path.push(heading);
  }
  return path;
}

/** Environments open at `pos` (outermost first), excluding `document`. Scans up to `pos`. */
export function environmentsAt(doc: Text, pos: number): string[] {
  const stack: string[] = [];
  const end = doc.lineAt(pos);
  let lineNumber = 0;
  for (const raw of doc.iterLines(1, end.number + 1)) {
    lineNumber++;
    const isLast = lineNumber === end.number;
    let text = isLast ? raw.slice(0, pos - end.from) : raw;
    const top = stack[stack.length - 1];
    if (!top || !VERBATIM.has(top)) text = stripComment(text);
    for (const m of text.matchAll(/\\(begin|end)\{([^}]*)\}/g)) {
      const current = stack[stack.length - 1];
      if (current && VERBATIM.has(current) && !(m[1] === 'end' && m[2] === current)) continue;
      if (m[1] === 'begin') stack.push(m[2]!);
      else {
        const index = stack.lastIndexOf(m[2]!);
        if (index >= 0) stack.length = index;
      }
    }
  }
  return stack.filter((env) => env !== 'document');
}

/** Whether `pos` is before `\begin{document}` (only meaningful for a root file). */
export function inPreamble(doc: Text, pos: number): boolean {
  const before = doc.sliceString(0, pos);
  return /\\documentclass/.test(before) && !/\\begin\{document\}/.test(before);
}

const headingCache = new WeakMap<Text, SectionHeading[]>();

/** `scanHeadings`, memoised per immutable document. */
export function headingsOf(doc: Text): SectionHeading[] {
  let headings = headingCache.get(doc);
  if (!headings) {
    headings = scanHeadings(doc);
    headingCache.set(doc, headings);
  }
  return headings;
}
