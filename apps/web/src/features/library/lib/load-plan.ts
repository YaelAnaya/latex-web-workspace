/**
 * Does the root `.tex` load the generated `pliego.bib`, and how to make it do so (ADR-0007 §3).
 * `loadsLibraryFile` mirrors the server's check (`latex_api.domain.library.loads_library_file`) so
 * the panel can tell when an unsaved buffer already loads it.
 */

export const LIBRARY_FILE = 'pliego.bib';

export const LOAD_COMMAND = { ADDBIBRESOURCE: 'addbibresource', BIBLIOGRAPHY: 'bibliography' } as const;
export type LoadCommand = (typeof LOAD_COMMAND)[keyof typeof LOAD_COMMAND];

/** One edit of the root `.tex`: insert `insert` at `[from, to)`. */
export interface LoadPlan {
  from: number;
  to: number;
  insert: string;
  command: LoadCommand;
  /** The resulting command as the user will read it, e.g. `\addbibresource{pliego.bib}`. */
  preview: string;
}

const ADDBIBRESOURCE = /\\addbibresource\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;
const BIBLIOGRAPHY = /\\bibliography\s*\{([^}]*)\}/g;
const BIBLATEX_PACKAGE = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbiblatex\b[^}]*\}/g;
const BIBLIOGRAPHY_STYLE = /\\bibliographystyle\s*\{/;
const END_DOCUMENT = /\\end\s*\{document\}/;

/** The text with every comment (`%` not escaped, to the end of the line) blanked out; offsets are kept. */
export function maskComments(tex: string): string {
  return tex.replace(/(^|[^\\])((?:\\\\)*)%[^\n]*/g, (match, before: string, slashes: string) => `${before}${slashes}${' '.repeat(match.length - before.length - slashes.length)}`);
}

const stemOf = (path: string) => (path.toLowerCase().endsWith('.bib') ? path.slice(0, -4) : path);

export function loadsLibraryFile(tex: string, path: string = LIBRARY_FILE): boolean {
  const code = maskComments(tex);
  const stem = stemOf(path);
  const names = new Set([path, `./${path}`]);
  for (const match of code.matchAll(ADDBIBRESOURCE)) if (names.has(match[1]!.trim())) return true;
  const listed = new Set([stem, path, `./${stem}`, `./${path}`]);
  for (const match of code.matchAll(BIBLIOGRAPHY)) if (match[1]!.split(',').some((item) => listed.has(item.trim()))) return true;
  return false;
}

const lastMatch = (code: string, pattern: RegExp) => [...code.matchAll(pattern)].at(-1);

/** End of the line holding `offset` (before its `\n`). */
function lineEnd(text: string, offset: number): number {
  const at = text.indexOf('\n', offset);
  return at < 0 ? text.length : at;
}

/**
 * Where and what to insert so `tex` loads `path`, or `null` when it already does (or there is no
 * sensible place). Preference: add the stem to an existing `\bibliography{…}` list; with biblatex,
 * a `\addbibresource{…}` line after the last one (or after `\usepackage{biblatex}`); otherwise a
 * BibTeX `\bibliography{…}` (with `\bibliographystyle{plain}` if none) before `\end{document}`.
 */
export function planLibraryLoad(tex: string, path: string = LIBRARY_FILE): LoadPlan | null {
  if (loadsLibraryFile(tex, path)) return null;
  const code = maskComments(tex);
  const stem = stemOf(path);

  const bibliography = lastMatch(code, BIBLIOGRAPHY);
  if (bibliography) {
    // Append to the list, right after its last non-blank character: `{refs}` → `{refs,pliego}`.
    const content = bibliography[1]!;
    const kept = content.trimEnd();
    const at = bibliography.index + bibliography[0].length - 1 - content.length + kept.length;
    const list = kept.trim().replace(/,\s*$/, '');
    const insert = list === '' || kept.endsWith(',') ? stem : `,${stem}`;
    return { from: at, to: at, insert, command: LOAD_COMMAND.BIBLIOGRAPHY, preview: `\\bibliography{${list ? `${list},` : ''}${stem}}` };
  }

  const command = `\\addbibresource{${path}}`;
  const anchor = lastMatch(code, ADDBIBRESOURCE) ?? lastMatch(code, BIBLATEX_PACKAGE);
  if (anchor) {
    const at = lineEnd(tex, anchor.index + anchor[0].length);
    return { from: at, to: at, insert: `\n${command}`, command: LOAD_COMMAND.ADDBIBRESOURCE, preview: command };
  }

  const end = END_DOCUMENT.exec(code);
  if (!end) return null;
  const lineStart = tex.lastIndexOf('\n', end.index - 1) + 1;
  const atLineStart = tex.slice(lineStart, end.index).trim() === '';
  const style = BIBLIOGRAPHY_STYLE.test(code) ? '' : '\\bibliographystyle{plain}\n';
  const preview = `\\bibliography{${stem}}`;
  return {
    from: atLineStart ? lineStart : end.index,
    to: atLineStart ? lineStart : end.index,
    insert: `${atLineStart ? '' : '\n'}${style}${preview}\n`,
    command: LOAD_COMMAND.BIBLIOGRAPHY,
    preview,
  };
}
