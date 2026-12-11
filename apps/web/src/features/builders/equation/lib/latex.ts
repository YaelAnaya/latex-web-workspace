import { isValidLabel } from '../../lib/label';
import type { PackageRequirement } from '../../lib/preamble';

export const EQUATION_MODE = { INLINE: 'inline', DISPLAY: 'display', EQUATION: 'equation' } as const;
export type EquationMode = (typeof EQUATION_MODE)[keyof typeof EQUATION_MODE];

export interface EquationDraft {
  latex: string;
  mode: EquationMode;
  /** Only used by `equation` mode. */
  label: string;
}

/** Wraps a formula for insertion. Display/equation bodies are indented two spaces. */
export function wrapEquation({ latex, mode, label }: EquationDraft): string {
  const body = latex.trim();
  switch (mode) {
    case EQUATION_MODE.INLINE:
      return `\\(${body}\\)`;
    case EQUATION_MODE.DISPLAY:
      return `\\[\n${indent(body)}\n\\]`;
    case EQUATION_MODE.EQUATION: {
      const lines = label.trim() && isValidLabel(label.trim()) ? [`  \\label{${label.trim()}}`] : [];
      return ['\\begin{equation}', ...lines, indent(body), '\\end{equation}'].join('\n');
    }
  }
}

const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n');

/** Block-level output must sit on its own lines (see padBlock). */
export const isBlockMode = (mode: EquationMode): boolean => mode === EQUATION_MODE.EQUATION;

/* ---------- reading an existing selection ---------- */

export interface MathExpression {
  mode: EquationMode;
  latex: string;
  label: string;
}

const LABEL_IN_BODY = /\\label\s*\{([^{}]*)\}/;

/**
 * Recognises a selection that is exactly one math expression: `\( \)`,
 * `\[ \]`, `$ $`, `$$ $$` or a numbered `equation` environment. Anything else
 * (including `equation*`) returns null: it is not rewritten.
 */
export function parseMathExpression(selection: string): MathExpression | null {
  const text = selection.trim();
  let match = /^\\\(([\s\S]*)\\\)$/.exec(text);
  if (match && !/\\\)/.test(match[1] ?? '')) return { mode: EQUATION_MODE.INLINE, latex: (match[1] ?? '').trim(), label: '' };
  match = /^\\\[([\s\S]*)\\\]$/.exec(text);
  if (match && !/\\\]/.test(match[1] ?? '')) return { mode: EQUATION_MODE.DISPLAY, latex: (match[1] ?? '').trim(), label: '' };
  match = /^\$\$([\s\S]*)\$\$$/.exec(text);
  if (match && !hasBareDollar(match[1] ?? '')) return { mode: EQUATION_MODE.DISPLAY, latex: (match[1] ?? '').trim(), label: '' };
  match = /^\$([\s\S]*)\$$/.exec(text);
  if (match && !hasBareDollar(match[1] ?? '')) return { mode: EQUATION_MODE.INLINE, latex: (match[1] ?? '').trim(), label: '' };
  match = /^\\begin\s*\{equation\}([\s\S]*)\\end\s*\{equation\}$/.exec(text);
  if (match && !/\\begin\s*\{equation\}/.test(match[1] ?? '')) {
    let body = match[1] ?? '';
    let label = '';
    const found = LABEL_IN_BODY.exec(body);
    if (found) {
      label = found[1] ?? '';
      body = body.replace(LABEL_IN_BODY, '');
    }
    return { mode: EQUATION_MODE.EQUATION, latex: body.trim(), label };
  }
  return null;
}

/** An unescaped `$` inside the body means the selection spans more than one expression. */
const hasBareDollar = (body: string) => /(?<!\\)\$/.test(body);

/* ---------- package requirements ---------- */

interface RequirementRule {
  pattern: RegExp;
  requirement: PackageRequirement;
}

const AMSMATH: PackageRequirement = { package: 'amsmath', satisfiedBy: ['amsmath', 'mathtools'] };
const AMSSYMB: PackageRequirement = { package: 'amssymb', satisfiedBy: ['amssymb', 'amsfonts'] };

const RULES: readonly RequirementRule[] = [
  { pattern: /\\begin\s*\{(?:[pbBvV]|small)?matrix\*?\}/, requirement: AMSMATH },
  { pattern: /\\begin\s*\{(?:align|alignat|flalign|gather|multline|split|aligned|gathered|alignedat|cases|subarray)\*?\}/, requirement: AMSMATH },
  { pattern: /\\(?:dfrac|tfrac|binom|dbinom|tbinom|text|operatorname|substack|boldsymbol|intertext|xrightarrow|xleftarrow)(?![A-Za-z])/, requirement: AMSMATH },
  { pattern: /\\(?:mathbb|mathfrak|varnothing|nexists|leqslant|geqslant|therefore|because|checkmark|lesssim|gtrsim|blacksquare|square|rightsquigarrow|circlearrowleft|circlearrowright)(?![A-Za-z])/, requirement: AMSSYMB },
];

/** Packages the generated LaTeX needs, in first-use order. */
export function requiredPackages(latex: string): PackageRequirement[] {
  const found: PackageRequirement[] = [];
  for (const rule of RULES) {
    if (rule.pattern.test(latex) && !found.includes(rule.requirement)) found.push(rule.requirement);
  }
  return found;
}

/* ---------- validation of generated code ---------- */

/** MathLive-only macros that LaTeX does not define. `placeholder` is blocking. */
const MATHLIVE_ONLY = ['placeholder', 'differentialD', 'capitalDifferentialD', 'exponentialE', 'imaginaryI'] as const;

export function findMathLiveOnlyCommands(latex: string): string[] {
  return MATHLIVE_ONLY.filter((name) => new RegExp(`\\\\${name}(?![A-Za-z])`).test(latex));
}

export function hasPlaceholder(latex: string): boolean {
  return /\\placeholder(?![A-Za-z])/.test(latex);
}
