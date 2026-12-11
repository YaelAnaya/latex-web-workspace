import { StreamLanguage, type StreamParser, type StringStream } from '@codemirror/language';
import { stex, stexMath } from '@codemirror/legacy-modes/mode/stex';
import { tags } from '@lezer/highlight';

/**
 * LaTeX highlighting = `stex` from @codemirror/legacy-modes (MIT, maintained
 * with CodeMirror) plus a thin wrapper that fixes the gaps found in the
 * ADR-0002 evaluation:
 *   - verbatim-like environments are opaque (no command/math highlighting);
 *   - display-math environments (equation, align, …) are tokenised as math;
 *   - citation keys are distinguished from \label/\ref arguments;
 *   - stex's copyState shares mutable plugin objects between states — we
 *     deep-copy them so incremental re-parsing is consistent.
 * See docs/adr/ADR-0002-frontend.md for the decision record.
 */

type StexState = { cmdState: object[]; f: unknown };

interface LatexState {
  inner: StexState;
  /** `\end{name}` that closes an opaque verbatim environment */
  verbatimEnd: string | null;
  /** `\end{name}` that closes a math environment */
  mathEnd: string | null;
  math: StexState | null;
  /** Citation command argument tracking: none → cmd → opt ([...]) / key ({...}) */
  cite: 'none' | 'cmd' | 'opt' | 'key';
}

const VERBATIM_ENVS = ['verbatim', 'Verbatim', 'lstlisting', 'minted', 'comment', 'alltt'];
const MATH_ENVS = ['equation', 'align', 'alignat', 'gather', 'multline', 'flalign', 'displaymath', 'math', 'eqnarray'];
const BEGIN_VERBATIM = new RegExp(String.raw`^\\begin\{(${VERBATIM_ENVS.join('|')})(\*?)\}`);
const BEGIN_MATH = new RegExp(String.raw`^\\begin\{(${MATH_ENVS.join('|')})(\*?)\}`);
const CITE_COMMAND = /^\\(?:no|auto|paren|text|foot|full|super)?cite[a-zA-Z]*\*?$/i;

const stexParser = stex as StreamParser<StexState>;
const mathParser = stexMath as StreamParser<StexState>;

function copyStex(state: StexState): StexState {
  return { cmdState: state.cmdState.map((plug) => Object.assign({}, plug)), f: state.f };
}

function tokenVerbatim(stream: StringStream, state: LatexState): string {
  const end = state.verbatimEnd ?? '';
  const idx = stream.string.indexOf(end, stream.pos);
  if (idx === stream.pos) {
    stream.pos += end.length;
    state.verbatimEnd = null;
    return 'keyword';
  }
  if (idx === -1) stream.skipToEnd();
  else stream.pos = idx;
  return 'string';
}

function tokenMathEnv(stream: StringStream, state: LatexState): string | null {
  const end = state.mathEnd ?? '';
  if (stream.match(end)) {
    state.mathEnd = null;
    state.math = null;
    return 'keyword';
  }
  if (!state.math) state.math = mathParser.startState!(2);
  return mathParser.token(stream, state.math);
}

export const latexParser: StreamParser<LatexState> = {
  name: 'latex',
  startState: (indentUnit) => ({
    inner: stexParser.startState!(indentUnit),
    verbatimEnd: null,
    mathEnd: null,
    math: null,
    cite: 'none',
  }),
  copyState: (s) => ({
    inner: copyStex(s.inner),
    verbatimEnd: s.verbatimEnd,
    mathEnd: s.mathEnd,
    math: s.math ? copyStex(s.math) : null,
    cite: s.cite,
  }),
  token(stream, state) {
    if (state.verbatimEnd) return tokenVerbatim(stream, state);
    if (state.mathEnd) return tokenMathEnv(stream, state);

    if (stream.sol() || stream.peek() === '\\') {
      const verb = stream.match(BEGIN_VERBATIM, false) as RegExpMatchArray | null;
      if (verb) {
        stream.match(BEGIN_VERBATIM);
        state.verbatimEnd = `\\end{${verb[1]}${verb[2]}}`;
        return 'keyword';
      }
      const math = stream.match(BEGIN_MATH, false) as RegExpMatchArray | null;
      if (math) {
        stream.match(BEGIN_MATH);
        state.mathEnd = `\\end{${math[1]}${math[2]}}`;
        state.math = null;
        return 'keyword';
      }
    }

    const style = stexParser.token(stream, state.inner);
    const text = stream.current();
    if (style === 'tag' && CITE_COMMAND.test(text)) {
      state.cite = 'cmd';
      return 'tag';
    }
    if (state.cite !== 'none') {
      if (style === 'comment') return style;
      if (text === '[' && state.cite === 'cmd') state.cite = 'opt';
      else if (text === ']' && state.cite === 'opt') state.cite = 'cmd';
      else if (text === '{' && state.cite === 'cmd') state.cite = 'key';
      else if (text === '}' && state.cite === 'key') state.cite = 'none';
      else if (state.cite === 'key' && style !== 'bracket' && /\S/.test(text)) return 'citation';
      else if (state.cite === 'cmd' && style === 'tag') state.cite = 'none';
    }
    return style;
  },
  blankLine(state, indentUnit) {
    if (state.verbatimEnd || state.mathEnd) return;
    stexParser.blankLine?.(state.inner, indentUnit);
    state.cite = 'none';
  },
  languageData: {
    commentTokens: { line: '%' },
    closeBrackets: { brackets: ['(', '[', '{', '$'] },
  },
  tokenTable: {
    citation: tags.special(tags.string),
    'variableName.special': tags.special(tags.variableName),
  },
};

export const latexLanguage = StreamLanguage.define(latexParser);
