import { explain, type Explanation } from '@/features/build/lib/explain';
import { lookupCommand } from './command-docs';

/**
 * What the problem card can say and do about one diagnostic: the plain-language reading from the
 * message catalogue (`features/build/lib/explain`), the package behind an undefined command (from
 * the command-docs catalogue) and quick fixes — only the deterministic ones:
 *
 * - load a package: `\usepackage{pkg}` added to the root preamble, when the command is documented
 *   as coming from that package and the root does not load it yet;
 * - wrap in `$…$`: when "Missing $ inserted" points at a line with exactly one math-only token
 *   (`x_i`, `a^2`) outside math.
 *
 * Unknown messages get no explanation and no fix; the card then shows the tool's own text.
 */

export interface DocumentEdit {
  path: string;
  from: number;
  to: number;
  insert: string;
}

export type QuickFix = { kind: 'loadPackage'; package: string; edit: DocumentEdit } | { kind: 'wrapMath'; text: string; edit: DocumentEdit };

export interface ProblemHelp {
  explanation: Explanation | null;
  /** Package that defines an undefined command (catalogue knowledge), when it is not the kernel. */
  package: string | null;
  fixes: QuickFix[];
}

export interface HelpInput {
  message: string;
  raw?: string | null;
  /** File of the problem, its current text and the problem's range in it. */
  path: string;
  text: string;
  from: number;
  to: number;
  /** The project's root `.tex` (path + current text) when known. */
  root?: { path: string; text: string } | null;
}

/** Packages whose loading changes more than one command (bibliography backends): never auto-added. */
const NOT_AUTO_LOADED = new Set(['latex', 'biblatex']);

/** The text with comments (unescaped `%` to the end of the line) blanked out; offsets are kept. */
export function maskComments(tex: string): string {
  return tex.replace(/(^|[^\\])((?:\\\\)*)%[^\n]*/g, (match, before: string, slashes: string) => `${before}${slashes}${' '.repeat(match.length - before.length - slashes.length)}`);
}

const USEPACKAGE = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g;

export function loadsPackage(tex: string, name: string): boolean {
  const code = maskComments(tex);
  const end = code.search(/\\begin\s*\{document\}/);
  const preamble = end < 0 ? code : code.slice(0, end);
  for (const m of preamble.matchAll(USEPACKAGE)) if (m[1]!.split(',').some((p) => p.trim() === name)) return true;
  return false;
}

/** Where `\usepackage{name}` goes: a new line after the last package of the preamble, else after `\documentclass`. */
export function planUsePackage(tex: string, name: string): { from: number; insert: string } | null {
  const code = maskComments(tex);
  const end = code.search(/\\begin\s*\{document\}/);
  const documentClass = code.search(/\\documentclass\b/);
  if (end < 0 || documentClass < 0 || documentClass > end || loadsPackage(tex, name)) return null;
  const preamble = code.slice(0, end);
  const last = [...preamble.matchAll(USEPACKAGE)].at(-1);
  const anchor = last ? last.index + last[0].length : documentClass;
  const lineEnd = code.indexOf('\n', anchor);
  const at = lineEnd < 0 || lineEnd > end ? end : lineEnd;
  return { from: at, insert: `\n\\usepackage{${name}}` };
}

/** Arguments that are names, not prose (labels, keys, paths): their `_` is not math. */
const NAME_ARGS = /\\(?:label|ref|eqref|autoref|cref|Cref|pageref|cite[a-zA-Z]*|url|href|input|include|includegraphics|bibliography|addbibresource|usepackage|documentclass)\*?(?:\[[^\]]*\])?\{[^}]*\}/g;
const INLINE_MATH = /\\\((?:.*?)\\\)|\$\$(?:.*?)\$\$|(?<!\\)\$(?:[^$\\]|\\.)*\$/g;
const MATH_TOKEN = /(?<![\\\w])[A-Za-z]+[_^](?:\{[^{}]*\}|[A-Za-z0-9])/g;

/** The single math-only token outside math on `lineText`, or null when there is none or more than one. */
export function loneMathToken(lineText: string): { from: number; to: number; text: string } | null {
  const blank = (m: string) => ' '.repeat(m.length);
  const masked = maskComments(lineText).replace(NAME_ARGS, blank).replace(INLINE_MATH, blank);
  const hits = [...masked.matchAll(MATH_TOKEN)];
  if (hits.length !== 1) return null;
  const hit = hits[0]!;
  return { from: hit.index, to: hit.index + hit[0].length, text: hit[0] };
}

const CITE_ARGUMENT = /\\(?:[a-zA-Z]*cite[a-zA-Z]*|nocite)\*?(?:\s*\[[^\]]*\])*\s*\{[^{}]*$/i;

/** `pos` is inside the key list of a `\cite`-family command (`\citep[p. 3]{a, b}`, `\textcite{x}`, `\nocite{…}`). */
export function insideCiteArgument(text: string, pos: number): boolean {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  return CITE_ARGUMENT.test(maskComments(text.slice(lineStart, pos)));
}

/** A key-like word taken from the diagnostic's range (TexLab names no key in its message). */
function rangeWord(text: string, from: number, to: number): string {
  const word = text.slice(from, to).trim();
  return word && word.length <= 80 && !/\s/.test(word) ? word : '';
}

export function problemHelp(input: HelpInput): ProblemHelp {
  const found = explain(input.message, input.raw);
  if (!found) return { explanation: null, package: null, fixes: [] };
  const params = { ...found.params };
  if ('key' in params && !params.key) params.key = rangeWord(input.text, input.from, input.to);
  if (found.code === 'undefinedCommand' && !params.command) {
    const word = rangeWord(input.text, input.from, input.to);
    if (word.startsWith('\\')) params.command = word;
  }
  // Same message, different meaning depending on where it sits (TexLab says "Undefined reference" for
  // both \ref{x} and \cite{x}; its brace errors also come from .bib files).
  let code = found.code;
  if (code === 'undefinedReference' && insideCiteArgument(input.text, input.from)) code = 'undefinedCitation';
  if ((code === 'runawayArgument' || code === 'extraBrace') && /\.bib$/i.test(input.path)) code = 'bibSyntax';
  const explanation: Explanation = { code, params };
  const fixes: QuickFix[] = [];
  let pkg: string | null = null;

  if (code === 'undefinedCommand' && params.command) {
    const doc = lookupCommand(params.command);
    if (doc && doc.package !== 'latex') {
      pkg = doc.package;
      const root = input.root;
      const plan = root && !NOT_AUTO_LOADED.has(pkg) ? planUsePackage(root.text, pkg) : null;
      if (root && plan) fixes.push({ kind: 'loadPackage', package: pkg, edit: { path: root.path, from: plan.from, to: plan.from, insert: plan.insert } });
    }
  }

  if (code === 'missingDollar') {
    const lineStart = input.text.lastIndexOf('\n', input.from - 1) + 1;
    const lineEnd = input.text.indexOf('\n', input.from);
    const token = loneMathToken(input.text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd));
    if (token) {
      fixes.push({
        kind: 'wrapMath',
        text: token.text,
        edit: { path: input.path, from: lineStart + token.from, to: lineStart + token.to, insert: `$${token.text}$` },
      });
    }
  }

  return { explanation, package: pkg, fixes };
}
