/**
 * Tolerant BibTeX parser with input ranges (M6-02, FR-11).
 *
 * Twin of `apps/api/src/latex_api/infrastructure/bibliography/parser.py`: both are verified
 * against the same fixtures in `tests/fixtures/bibtex/*.json`, so change one, change the other.
 * BibTeX semantics, no backslash escaping: text outside entries is a comment, an entry starts
 * at any `@`, `@comment{…}` is skipped as a balanced group, `@string`/`@preamble` produce no
 * entry, values keep their raw source (`#` concatenation included) and a malformed entry adds a
 * warning, is dropped and scanning resumes right after its opening delimiter.
 *
 * Ranges are half-open `[start, end)` UTF-16 offsets, i.e. directly usable on a CodeMirror doc.
 */

export interface Span {
  start: number;
  end: number;
}

export interface BibField {
  name: string;
  /** Name start to value end. */
  range: Span;
  nameRange: Span;
  valueRange: Span;
  /** Raw source of the value (delimiters and `#` kept). */
  value: string;
  /** Delimiters stripped, braces removed, whitespace collapsed. */
  plain: string;
}

export interface ParsedEntry {
  type: string;
  key: string;
  /** `@` through the closing delimiter (inclusive). */
  range: Span;
  keyRange: Span;
  fields: BibField[];
}

export interface ParseWarning {
  code: string;
  range: Span;
  /** 1-based. */
  line: number;
}

export interface ParseResult {
  entries: ParsedEntry[];
  warnings: ParseWarning[];
}

const WS = ' \t\n\r\f\v';
const TYPE_EXTRA = '_-:';
const WS_RUN = /[ \t\n\r\f\v]+/g;
const WS_EDGE = /^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g;

class Malformed extends Error {
  readonly code: string;
  readonly pos: number;
  readonly resume: number;

  constructor(code: string, pos: number, resume: number) {
    super(code);
    this.code = code;
    this.pos = pos;
    this.resume = resume;
  }
}

function isTypeChar(ch: string): boolean {
  return /^[A-Za-z0-9]$/.test(ch) || TYPE_EXTRA.includes(ch);
}

function plainOf(parts: string[]): string {
  const joined = parts.join('');
  let out = '';
  let prev = '';
  for (const ch of joined) {
    if ((ch === '{' || ch === '}') && prev !== '\\') {
      prev = ch;
      continue;
    }
    out += ch;
    prev = ch;
  }
  return out.replace(WS_RUN, ' ').replace(WS_EDGE, '');
}

interface ValueResult {
  start: number;
  end: number;
  plain: string;
}

class Parser {
  readonly entries: ParsedEntry[] = [];
  readonly warnings: Array<{ code: string; pos: number }> = [];
  private readonly text: string;
  private readonly n: number;

  constructor(text: string) {
    this.text = text;
    this.n = text.length;
  }

  private ws(from: number): number {
    let i = from;
    while (i < this.n && WS.includes(this.text.charAt(i))) i += 1;
    return i;
  }

  run(): void {
    let i = 0;
    for (;;) {
      const at = this.text.indexOf('@', i);
      if (at < 0) return;
      try {
        i = this.block(at);
      } catch (error) {
        if (!(error instanceof Malformed)) throw error;
        this.warnings.push({ code: error.code, pos: error.pos });
        i = error.resume;
      }
    }
  }

  private block(at: number): number {
    const { text, n } = this;
    let j = this.ws(at + 1);
    const typeStart = j;
    while (j < n && isTypeChar(text.charAt(j))) j += 1;
    if (j === typeStart) throw new Malformed('missing-type', j, at + 1);
    const kind = text.slice(typeStart, j).toLowerCase();
    j = this.ws(j);
    const hasOpen = j < n && (text.charAt(j) === '{' || text.charAt(j) === '(');
    if (kind === 'comment') return hasOpen ? this.skipGroup(j) : j;
    if (!hasOpen) throw new Malformed('missing-open', j, at + 1);
    const close = text.charAt(j) === '{' ? '}' : ')';
    const body = j + 1;
    if (kind === 'string') return this.fields(body, close, body, null);
    if (kind === 'preamble') {
      let i = this.ws(body);
      if (i < n && text.charAt(i) === close) return i + 1;
      const value = this.value(i, close, body);
      i = this.ws(value.end);
      if (i >= n) throw new Malformed('unexpected-eof', n, body);
      if (text.charAt(i) !== close) throw new Malformed('expected-comma', i, body);
      return i + 1;
    }
    return this.entry(at, kind, close, body);
  }

  private skipGroup(j: number): number {
    const { text, n } = this;
    const opener = text.charAt(j);
    const closer = opener === '{' ? '}' : ')';
    let depth = 0;
    for (let i = j; i < n; i += 1) {
      const ch = text.charAt(i);
      if (ch === opener) depth += 1;
      else if (ch === closer) {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
    }
    return j + 1; // unbalanced: ignore silently, resume after the opener
  }

  private entry(at: number, kind: string, close: string, body: number): number {
    const { text, n } = this;
    let i = this.ws(body);
    const keyStart = i;
    const stop = `,{}="${close === ')' ? ')' : ''}`;
    while (i < n && !WS.includes(text.charAt(i)) && !stop.includes(text.charAt(i))) i += 1;
    if (i === keyStart) throw new Malformed(i >= n ? 'unexpected-eof' : 'missing-key', i, body);
    const key = text.slice(keyStart, i);
    const keyRange = { start: keyStart, end: i };
    i = this.ws(i);
    if (i >= n) throw new Malformed('unexpected-eof', n, body);
    if (text.charAt(i) === ',') i += 1;
    else if (text.charAt(i) !== close) throw new Malformed('expected-comma', i, body);
    const fields: BibField[] = [];
    const end = this.fields(i, close, body, fields);
    this.entries.push({ type: kind, key, range: { start: at, end }, keyRange, fields });
    return end;
  }

  private fields(from: number, close: string, body: number, out: BibField[] | null): number {
    const { text, n } = this;
    const nameStop = `=,{}"#${close === ')' ? ')' : ''}`;
    let i = from;
    for (;;) {
      i = this.ws(i);
      if (i >= n) throw new Malformed('unexpected-eof', n, body);
      const ch = text.charAt(i);
      if (ch === close) return i + 1;
      if (ch === ',') {
        i += 1;
        continue;
      }
      const nameStart = i;
      while (i < n && !WS.includes(text.charAt(i)) && !nameStop.includes(text.charAt(i))) i += 1;
      if (i === nameStart) throw new Malformed('expected-field-name', i, body);
      const nameEnd = i;
      i = this.ws(i);
      if (i >= n) throw new Malformed('unexpected-eof', n, body);
      if (text.charAt(i) !== '=') throw new Malformed('expected-equals', i, body);
      i = this.ws(i + 1);
      const value = this.value(i, close, body);
      out?.push({
        name: text.slice(nameStart, nameEnd).toLowerCase(),
        range: { start: nameStart, end: value.end },
        nameRange: { start: nameStart, end: nameEnd },
        valueRange: { start: value.start, end: value.end },
        value: text.slice(value.start, value.end),
        plain: value.plain,
      });
      i = this.ws(value.end);
      if (i >= n) throw new Malformed('unexpected-eof', n, body);
      if (text.charAt(i) === ',') i += 1;
      else if (text.charAt(i) !== close) throw new Malformed('expected-comma', i, body);
    }
  }

  private value(from: number, close: string, body: number): ValueResult {
    const { text, n } = this;
    const bareStop = `,#{}"${close === ')' ? ')' : ''}`;
    const parts: string[] = [];
    let i = from;
    for (;;) {
      if (i >= n) throw new Malformed('unexpected-eof', n, body);
      const ch = text.charAt(i);
      let end: number;
      if (ch === '{') {
        let depth = 0;
        let j = i;
        while (j < n) {
          const c = text.charAt(j);
          if (c === '{') depth += 1;
          else if (c === '}') {
            depth -= 1;
            if (depth === 0) break;
          }
          j += 1;
        }
        if (j >= n) throw new Malformed('unexpected-eof', n, body);
        parts.push(text.slice(i + 1, j));
        end = j + 1;
      } else if (ch === '"') {
        let depth = 0;
        let j = i + 1;
        while (j < n) {
          const c = text.charAt(j);
          if (c === '{') depth += 1;
          else if (c === '}' && depth > 0) depth -= 1;
          else if (c === '"' && depth === 0) break;
          j += 1;
        }
        if (j >= n) throw new Malformed('unexpected-eof', n, body);
        parts.push(text.slice(i + 1, j));
        end = j + 1;
      } else {
        let j = i;
        while (j < n && !WS.includes(text.charAt(j)) && !bareStop.includes(text.charAt(j))) j += 1;
        if (j === i) throw new Malformed('expected-value', i, body);
        parts.push(text.slice(i, j));
        end = j;
      }
      i = this.ws(end);
      if (i < n && text.charAt(i) === '#') {
        i = this.ws(i + 1);
        continue;
      }
      return { start: from, end, plain: plainOf(parts) };
    }
  }
}

export function parseBibtex(text: string): ParseResult {
  const parser = new Parser(text);
  parser.run();
  const lineOf = (pos: number): number => {
    let line = 1;
    for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line += 1;
    return line;
  };
  return {
    entries: parser.entries,
    warnings: parser.warnings.map(({ code, pos }) => ({
      code,
      range: { start: pos, end: Math.min(pos + 1, text.length) },
      line: lineOf(pos),
    })),
  };
}
