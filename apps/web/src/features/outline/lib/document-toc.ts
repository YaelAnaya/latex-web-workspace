import type { Text } from '@codemirror/state';
import { headingsOf } from '@/features/editor/lib/document-structure';

/**
 * Table of contents of a LaTeX document (FR-10): headings numbered like LaTeX numbers them,
 * plus the figures and tables each section holds (by caption) and how many display equations.
 * Built locally from the buffer, so it follows unsaved edits and works without TexLab or for
 * untrusted projects. Never exposes command or environment names: macro definitions, lists,
 * items and equations are not entries. Comments and verbatim-like environments are skipped
 * for headings (`scanHeadings`); figures/tables and equations are found per line.
 */

export interface TocCounts {
  figures: number;
  tables: number;
  equations: number;
}

export interface TocEntry {
  index: number;
  /** 0 = the outermost heading level used in the document. */
  depth: number;
  /** "2.1"; null for starred (unnumbered) headings. */
  number: string | null;
  title: string;
  /** 1-based line of the heading. */
  line: number;
  parent: number | null;
  children: number[];
  /** Content before the next heading of any level. */
  own: TocCounts;
}

export interface TocFloat {
  kind: 'figure' | 'table';
  /** Per-kind sequence, as LaTeX numbers it. */
  number: number;
  caption: string;
  /** 1-based lines of `\begin` and `\end`. */
  line: number;
  endLine: number;
  entry: number | null;
}

export interface DocumentToc {
  entries: TocEntry[];
  roots: number[];
  floats: TocFloat[];
  /** First line after the body (`\end{document}`), or past the last line. */
  endLine: number;
}

const FLOAT_BEGIN = /\\begin\{(figure|table)\*?\}/;
const FLOAT_END = /\\end\{(figure|table)\*?\}/;
const EQUATION = /\\begin\{(equation|align|gather|multline)\}/;
const CAPTION = /\\caption(?:\[[^\]]*\])?\{((?:[^{}]|\{[^{}]*\})*)\}/;
const STARRED = /^\\[A-Za-z]+\*/;

function stripComment(text: string): string {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '%') return text.slice(0, i);
  }
  return text;
}

/** Plain text of a caption: drops `\cmd` wrappers, braces and math delimiters. */
function plain(raw: string): string {
  return raw
    .replace(/\\(La)?TeX\b(\{\})?/g, (_, la: string | undefined) => (la ? 'LaTeX' : 'TeX'))
    .replace(/\\[A-Za-z@]+\*?\s*/g, '')
    .replace(/[{}$]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Line of `\end{document}` (1-based), or past the last line. */
function bodyEnd(doc: Text): number {
  let lineNumber = 0;
  for (const raw of doc.iterLines()) {
    lineNumber++;
    if (raw.includes('\\end{document}') && /\\end\{document\}/.test(stripComment(raw))) return lineNumber;
  }
  return doc.lines + 1;
}

export function buildToc(doc: Text): DocumentToc {
  const endLine = bodyEnd(doc);
  const headings = headingsOf(doc).filter((h) => h.line < endLine);
  const base = headings.length > 0 ? Math.min(...headings.map((h) => h.level)) : 0;

  const counters = [0, 0, 0, 0, 0, 0, 0];
  const entries: TocEntry[] = [];
  const roots: number[] = [];
  const stack: number[] = [];
  headings.forEach((h, index) => {
    const depth = h.level - base;
    let number: string | null = null;
    // Starred headings get no number and don't advance the counters.
    if (!STARRED.test(doc.sliceString(h.from, h.from + 24))) {
      counters[depth]!++;
      for (let d = depth + 1; d < counters.length; d++) counters[d] = 0;
      number = counters.slice(0, depth + 1).join('.');
    }
    while (stack.length > 0 && entries[stack[stack.length - 1]!]!.depth >= depth) stack.pop();
    const parent = stack.length > 0 ? stack[stack.length - 1]! : null;
    entries.push({ index, depth, number, title: h.title, line: h.line, parent, children: [], own: { figures: 0, tables: 0, equations: 0 } });
    if (parent === null) roots.push(index);
    else entries[parent]!.children.push(index);
    stack.push(index);
  });

  const floats: TocFloat[] = [];
  const seq = { figure: 0, table: 0 };
  let open: TocFloat | null = null;
  let owner: number | null = null;
  let next = 0;
  let lineNumber = 0;
  for (const raw of doc.iterLines(1, endLine)) {
    lineNumber++;
    while (next < entries.length && entries[next]!.line <= lineNumber) owner = next++;
    const text = stripComment(raw);
    const begin = FLOAT_BEGIN.exec(text);
    if (begin && !open) open = { kind: begin[1] as TocFloat['kind'], number: 0, caption: '', line: lineNumber, endLine: lineNumber, entry: owner };
    if (open) {
      const caption = open.number === 0 ? CAPTION.exec(text) : null;
      if (caption) {
        open.number = ++seq[open.kind];
        open.caption = plain(caption[1]!);
        floats.push(open);
        if (owner !== null) entries[owner]!.own[open.kind === 'figure' ? 'figures' : 'tables']++;
      }
      if (FLOAT_END.test(text)) {
        open.endLine = lineNumber;
        open = null;
      }
    }
    if (EQUATION.test(text) && owner !== null) entries[owner]!.own.equations++;
  }

  return { entries, roots, floats, endLine };
}

const tocCache = new WeakMap<Text, DocumentToc>();

/** `buildToc`, memoised per immutable document. */
export function tocOf(doc: Text): DocumentToc {
  let toc = tocCache.get(doc);
  if (!toc) {
    toc = buildToc(doc);
    tocCache.set(doc, toc);
  }
  return toc;
}

/** Innermost entry containing the 1-based `line`; null in the preamble or after the body. */
export function entryAtLine(toc: DocumentToc, line: number): TocEntry | null {
  let found: TocEntry | null = null;
  for (const e of toc.entries) {
    if (e.line > line) break;
    found = e;
  }
  return found && line < toc.endLine ? found : null;
}

/** The figure/table whose `\begin`…`\end` contains the 1-based `line`. */
export function floatAtLine(toc: DocumentToc, line: number): TocFloat | null {
  return toc.floats.find((f) => line >= f.line && line <= f.endLine) ?? null;
}

/** Every descendant index, in document order. */
export function descendants(toc: DocumentToc, entry: TocEntry): number[] {
  const out: number[] = [];
  const walk = (i: number) => {
    out.push(i);
    toc.entries[i]!.children.forEach(walk);
  };
  entry.children.forEach(walk);
  return out;
}

/** Own counts plus every descendant's. */
export function subtreeCounts(toc: DocumentToc, entry: TocEntry): TocCounts {
  const total = { ...entry.own };
  for (const i of descendants(toc, entry)) {
    const c = toc.entries[i]!.own;
    total.figures += c.figures;
    total.tables += c.tables;
    total.equations += c.equations;
  }
  return total;
}

/** Widest number per depth (in `ch`), so the titles of a level share one left edge. */
export function numberWidths(toc: DocumentToc): number[] {
  const widths: number[] = [];
  for (const e of toc.entries) widths[e.depth] = Math.max(widths[e.depth] ?? 0, e.number?.length ?? 0);
  return Array.from(widths, (w) => (w ?? 0) + 0.5);
}

/** Accent- and case-insensitive form for search. */
export const foldText = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
