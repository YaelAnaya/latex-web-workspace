import { StreamLanguage, type StreamParser } from '@codemirror/language';
import { tags } from '@lezer/highlight';

/**
 * Minimal BibTeX tokenizer (no BibTeX mode exists in @codemirror/legacy-modes).
 * Highlights entry types, citation keys, field names, braced/quoted values,
 * numbers, `#` concatenation and comments (text outside entries is a
 * comment for BibTeX). It never rewrites text; parsing for the bibliography
 * panel is a separate concern (FR-11).
 */

const PHASE = {
  OUTSIDE: 0,
  AFTER_TYPE: 1,
  KEY: 2,
  FIELD: 3,
  VALUE: 4,
} as const;
type Phase = (typeof PHASE)[keyof typeof PHASE];

export interface BibState {
  phase: Phase;
  /** Entry delimiter nesting depth ({ or ( opening the entry = 1) */
  depth: number;
  /** Nesting depth inside a braced value */
  valueDepth: number;
  inQuote: boolean;
  closer: '}' | ')';
  /** @comment / @preamble bodies are not key/field structured */
  raw: boolean;
}

export const bibtexParser: StreamParser<BibState> = {
  name: 'bibtex',
  startState: () => ({ phase: PHASE.OUTSIDE, depth: 0, valueDepth: 0, inQuote: false, closer: '}', raw: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    // Inside a braced or quoted value (may span lines)
    if (state.valueDepth > 0 || state.inQuote) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === '\\') {
          stream.next();
        } else if (ch === '{') state.valueDepth++;
        else if (ch === '}') {
          if (state.valueDepth === 0) {
            stream.backUp(1);
            break;
          }
          state.valueDepth--;
          if (state.valueDepth === 0 && !state.inQuote) break;
        } else if (ch === '"' && state.inQuote && state.valueDepth === 0) {
          state.inQuote = false;
          break;
        }
      }
      return 'string';
    }

    if (stream.eatSpace()) return null;

    if (state.phase === PHASE.OUTSIDE) {
      if (stream.match(/^@[a-zA-Z]+/)) {
        const type = stream.current().slice(1).toLowerCase();
        state.raw = type === 'comment' || type === 'preamble' || type === 'string';
        state.phase = PHASE.AFTER_TYPE;
        return 'keyword';
      }
      if (!stream.skipTo('@')) stream.skipToEnd();
      return 'comment';
    }

    if (state.phase === PHASE.AFTER_TYPE) {
      const ch = stream.next();
      if (ch === '{' || ch === '(') {
        state.closer = ch === '{' ? '}' : ')';
        state.depth = 1;
        state.phase = state.raw ? PHASE.VALUE : PHASE.KEY;
        return 'bracket';
      }
      state.phase = PHASE.OUTSIDE;
      return 'invalid';
    }

    const ch = stream.peek();
    if (ch === state.closer) {
      stream.next();
      state.phase = PHASE.OUTSIDE;
      state.depth = 0;
      state.raw = false;
      return 'bracket';
    }
    if (ch === ',') {
      stream.next();
      state.phase = PHASE.FIELD;
      return 'punctuation';
    }

    if (state.phase === PHASE.KEY) {
      if (stream.match(/^[^,\s{}()"#%~=]+/)) {
        state.phase = PHASE.FIELD;
        return 'citation';
      }
      stream.next();
      return 'invalid';
    }

    if (state.phase === PHASE.FIELD) {
      if (stream.match(/^[a-zA-Z][\w\-:.+]*/)) return 'propertyName';
      if (stream.eat('=')) {
        state.phase = PHASE.VALUE;
        return 'operator';
      }
      stream.next();
      return 'invalid';
    }

    // VALUE
    if (ch === '{') {
      stream.next();
      state.valueDepth = 1;
      return 'string';
    }
    if (ch === '"') {
      stream.next();
      state.inQuote = true;
      return 'string';
    }
    if (stream.match(/^\d+/)) return 'number';
    if (stream.eat('#')) return 'operator';
    if (stream.match(/^[a-zA-Z][\w\-:.]*/)) return 'variableName';
    if (stream.eat('=')) return 'operator';
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '%' },
  },
  tokenTable: {
    citation: tags.special(tags.string),
    invalid: tags.invalid,
  },
};

export const bibtexLanguage = StreamLanguage.define(bibtexParser);
