import { describe, expect, it } from 'vitest';
import {
  EQUATION_MODE,
  findMathLiveOnlyCommands,
  hasPlaceholder,
  isBlockMode,
  parseMathExpression,
  requiredPackages,
  wrapEquation,
} from './latex';

const FRAC = '\\frac{a}{b}';

describe('wrapEquation', () => {
  it('wraps inline as \\( … \\)', () => {
    expect(wrapEquation({ latex: FRAC, mode: EQUATION_MODE.INLINE, label: 'ignored' })).toBe('\\(\\frac{a}{b}\\)');
  });

  it('wraps display as \\[ … \\]', () => {
    expect(wrapEquation({ latex: FRAC, mode: EQUATION_MODE.DISPLAY, label: '' })).toBe('\\[\n  \\frac{a}{b}\n\\]');
  });

  it('wraps a numbered equation, with and without a label', () => {
    expect(wrapEquation({ latex: FRAC, mode: EQUATION_MODE.EQUATION, label: '' })).toBe('\\begin{equation}\n  \\frac{a}{b}\n\\end{equation}');
    expect(wrapEquation({ latex: FRAC, mode: EQUATION_MODE.EQUATION, label: ' eq:frac ' })).toBe(
      '\\begin{equation}\n  \\label{eq:frac}\n  \\frac{a}{b}\n\\end{equation}',
    );
  });

  it('drops an invalid label instead of emitting broken LaTeX', () => {
    expect(wrapEquation({ latex: 'x', mode: EQUATION_MODE.EQUATION, label: 'a b}' })).not.toContain('\\label');
  });

  it('indents every line of a multi-line matrix body', () => {
    const matrix = '\\begin{pmatrix}\n1 & 0\\\\\n0 & 1\n\\end{pmatrix}';
    expect(wrapEquation({ latex: matrix, mode: EQUATION_MODE.DISPLAY, label: '' })).toBe(
      '\\[\n  \\begin{pmatrix}\n  1 & 0\\\\\n  0 & 1\n  \\end{pmatrix}\n\\]',
    );
  });

  it('only the numbered environment is block-level', () => {
    expect(isBlockMode(EQUATION_MODE.EQUATION)).toBe(true);
    expect(isBlockMode(EQUATION_MODE.INLINE)).toBe(false);
    expect(isBlockMode(EQUATION_MODE.DISPLAY)).toBe(false);
  });
});

describe('parseMathExpression', () => {
  it.each([
    ['\\(x^2\\)', { mode: 'inline', latex: 'x^2', label: '' }],
    ['\\[ \\int_0^1 f \\]', { mode: 'display', latex: '\\int_0^1 f', label: '' }],
    ['$a+b$', { mode: 'inline', latex: 'a+b', label: '' }],
    ['$$a+b$$', { mode: 'display', latex: 'a+b', label: '' }],
    ['\\begin{equation}\n  \\label{eq:e}\n  E=mc^2\n\\end{equation}', { mode: 'equation', latex: 'E=mc^2', label: 'eq:e' }],
    ['\\begin{equation} x \\end{equation}', { mode: 'equation', latex: 'x', label: '' }],
  ])('recognises %j', (text, expected) => {
    expect(parseMathExpression(text)).toEqual(expected);
  });

  it.each([
    ['plain text'],
    ['$a$ and $b$'],
    ['\\(a\\) and \\(b\\)'],
    ['\\begin{equation*} x \\end{equation*}'],
    ['\\begin{align} x \\end{align}'],
    ['$$a$ b$$'],
    [''],
  ])('does not treat %j as a single math expression', (text) => {
    expect(parseMathExpression(text)).toBeNull();
  });

  it('round-trips with wrapEquation', () => {
    const draft = { latex: '\\frac{1}{2}', mode: EQUATION_MODE.EQUATION, label: 'eq:half' } as const;
    expect(parseMathExpression(wrapEquation(draft))).toEqual(draft);
  });
});

describe('requiredPackages', () => {
  const names = (latex: string) => requiredPackages(latex).map((r) => r.package);

  it('needs nothing for plain math', () => {
    expect(names('\\frac{a}{b} + \\sqrt{x} + \\alpha')).toEqual([]);
  });

  it('flags amsmath for matrices, cases, \\text and \\binom', () => {
    expect(names('\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}')).toEqual(['amsmath']);
    expect(names('\\begin{cases}1\\\\2\\end{cases}')).toEqual(['amsmath']);
    expect(names('x \\text{ if } y')).toEqual(['amsmath']);
    expect(names('\\binom{n}{k}')).toEqual(['amsmath']);
  });

  it('flags amssymb for \\mathbb and lists each package once', () => {
    expect(names('\\mathbb{R} \\begin{bmatrix}1\\end{bmatrix} \\dfrac{1}{2}')).toEqual(['amsmath', 'amssymb']);
  });

  it('does not confuse a longer command with a flagged one', () => {
    expect(names('\\textbf{x}')).toEqual([]);
  });
});

describe('MathLive-specific output', () => {
  it('detects placeholders and non-standard macros', () => {
    expect(hasPlaceholder('\\frac{\\placeholder{}}{2}')).toBe(true);
    expect(hasPlaceholder('\\frac{1}{2}')).toBe(false);
    expect(findMathLiveOnlyCommands('\\differentialD x \\exponentialE')).toEqual(['differentialD', 'exponentialE']);
  });
});
