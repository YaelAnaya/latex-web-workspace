import { StringStream } from '@codemirror/language';
import type { StreamParser } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { bibtexParser } from './bibtex-language';
import { languageIdForPath } from './languages';
import { latexParser } from './latex-language';

/** Runs a stream parser over text and returns [token, style] pairs (whitespace/null skipped). */
function tokenize<S>(parser: StreamParser<S>, text: string): [string, string][] {
  const state = parser.startState!(2);
  const out: [string, string][] = [];
  for (const line of text.split('\n')) {
    if (line === '') {
      parser.blankLine?.(state, 2);
      continue;
    }
    const stream = new StringStream(line, 4, 2);
    while (!stream.eol()) {
      const style = parser.token(stream, state);
      const tok = stream.current();
      if (style) out.push([tok, style]);
      stream.start = stream.pos;
    }
  }
  return out;
}

const styleOf = (tokens: [string, string][], text: string) => tokens.find(([t]) => t === text)?.[1];

describe('LaTeX tokenizer (stex + wrapper)', () => {
  it('highlights commands, comments and inline math', () => {
    const tokens = tokenize(latexParser, '\\section{Intro} % note\n$x^2$');
    expect(styleOf(tokens, '\\section')).toBe('tag');
    expect(styleOf(tokens, '% note')).toBe('comment');
    expect(styleOf(tokens, '$')).toBe('keyword');
    expect(styleOf(tokens, 'x')).toBe('variableName.special');
  });

  it('treats escaped percent as text, not a comment', () => {
    const tokens = tokenize(latexParser, '50\\% done');
    expect(tokens.some(([, s]) => s === 'comment')).toBe(false);
  });

  it('keeps verbatim environments opaque', () => {
    const tokens = tokenize(latexParser, '\\begin{verbatim}\n\\notacommand $ % x\n\\end{verbatim}\n\\textbf{b}');
    expect(styleOf(tokens, '\\notacommand $ % x')).toBe('string');
    expect(tokens.some(([t, s]) => t === '\\notacommand' && s === 'tag')).toBe(false);
    expect(styleOf(tokens, '\\end{verbatim}')).toBe('keyword');
    expect(styleOf(tokens, '\\textbf')).toBe('tag'); // normal again afterwards
  });

  it('tokenises display-math environments as math, including starred forms', () => {
    const tokens = tokenize(latexParser, '\\begin{align*}\na &= b\n\\end{align*}');
    expect(styleOf(tokens, '\\begin{align*}')).toBe('keyword');
    expect(styleOf(tokens, 'a')).toBe('variableName.special');
    expect(styleOf(tokens, '\\end{align*}')).toBe('keyword');
  });

  it('distinguishes citation keys from \\label/\\ref arguments', () => {
    const tokens = tokenize(latexParser, '\\cite{knuth84} \\ref{sec}');
    expect(styleOf(tokens, 'knuth84')).toBe('citation');
    expect(styleOf(tokens, 'sec')).toBe('atom');
    const paren = tokenize(latexParser, '\\parencite[p.~3]{lamport}');
    expect(styleOf(paren, 'lamport')).toBe('citation');
  });

  it('copyState does not share mutable command state', () => {
    const state = latexParser.startState!(2);
    const stream = new StringStream('\\begin{', 4, 2);
    latexParser.token(stream, state);
    const copy = latexParser.copyState!(state);
    expect(copy.inner.cmdState).not.toBe(state.inner.cmdState);
    expect(copy.inner.cmdState[0]).not.toBe(state.inner.cmdState[0]);
  });
});

describe('BibTeX tokenizer', () => {
  const src = '% header\n@article{knuth84,\n  title = {The {\\TeX}book},\n  year = 1984,\n  note = "x" # month\n}';
  const tokens = tokenize(bibtexParser, src);

  it('highlights entry type, key, fields and values', () => {
    expect(styleOf(tokens, '% header')).toBe('comment');
    expect(styleOf(tokens, '@article')).toBe('keyword');
    expect(styleOf(tokens, 'knuth84')).toBe('citation');
    expect(styleOf(tokens, 'title')).toBe('propertyName');
    expect(styleOf(tokens, '1984')).toBe('number');
    expect(styleOf(tokens, '#')).toBe('operator');
    expect(tokens.filter(([, s]) => s === 'string').map(([t]) => t).join('')).toContain('The {\\TeX}book}');
  });

  it('returns to "outside" after the closing brace', () => {
    expect(tokens.at(-1)).toEqual(['}', 'bracket']);
  });
});

describe('languageIdForPath', () => {
  it.each([
    ['main.tex', 'latex'],
    ['chapters/intro.TEX', 'latex'],
    ['style.sty', 'latex'],
    ['refs.bib', 'bibtex'],
    ['notes.txt', 'plaintext'],
  ])('%s → %s', (path, id) => expect(languageIdForPath(path)).toBe(id));
});
