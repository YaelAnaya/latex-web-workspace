import type { Text } from '@codemirror/state';
import type { Position, Range } from '@/lib/api-contract';

/**
 * CodeMirror offsets and LSP positions are both measured in UTF-16 code
 * units, so conversion is line arithmetic — as long as the line structure
 * is the same. The CodeMirror document is LF-normalised (see text-format.ts);
 * CRLF/CR line breaks in disk text count as a single break, exactly like
 * LSP, and `\r` is never part of a line's characters.
 *
 * All positions are 0-based; ranges are end-exclusive (TRD §4).
 */

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Moves `character` back one unit if it would split a surrogate pair. */
function snapToCodePoint(lineText: string, character: number): number {
  if (character > 0 && character < lineText.length) {
    const prev = lineText.charCodeAt(character - 1);
    const next = lineText.charCodeAt(character);
    if (isHighSurrogate(prev) && isLowSurrogate(next)) return character - 1;
  }
  return character;
}

/** CodeMirror offset → LSP position. Offsets outside the doc are clamped. */
export function offsetToPosition(doc: Text, offset: number): Position {
  const clamped = Math.max(0, Math.min(offset, doc.length));
  const line = doc.lineAt(clamped);
  return { line: line.number - 1, character: clamped - line.from };
}

/**
 * LSP position → CodeMirror offset. Per the LSP spec, a character beyond
 * the line length defaults back to the line length; a line beyond the
 * document clamps to the document end. Never splits a surrogate pair.
 */
export function positionToOffset(doc: Text, position: Position): number {
  if (position.line < 0) return 0;
  if (position.line >= doc.lines) return doc.length;
  const line = doc.line(position.line + 1);
  const character = Math.max(0, Math.min(position.character, line.length));
  return line.from + snapToCodePoint(line.text, character);
}

export function rangeToOffsets(doc: Text, range: Range): { from: number; to: number } {
  const from = positionToOffset(doc, range.start);
  const to = positionToOffset(doc, range.end);
  return from <= to ? { from, to } : { from: to, to: from };
}

export function offsetsToRange(doc: Text, from: number, to: number): Range {
  return { start: offsetToPosition(doc, from), end: offsetToPosition(doc, to) };
}

const LINE_BREAK = /\r\n|\r|\n/g;

/** Splits raw text (any EOL) into lines without terminators. */
export function splitLines(text: string): string[] {
  return text.split(LINE_BREAK);
}

/**
 * LSP position → offset in a *raw* string that may contain CRLF/CR (e.g.
 * disk text or a build log source). Useful when mapping diagnostics computed
 * on un-normalised text.
 */
export function positionToRawOffset(text: string, position: Position): number {
  let lineStart = 0;
  let line = 0;
  LINE_BREAK.lastIndex = 0;
  while (line < position.line) {
    const match = LINE_BREAK.exec(text);
    if (!match) return text.length;
    lineStart = match.index + match[0].length;
    line++;
  }
  LINE_BREAK.lastIndex = lineStart;
  const next = LINE_BREAK.exec(text);
  const lineEnd = next ? next.index : text.length;
  LINE_BREAK.lastIndex = 0;
  const lineText = text.slice(lineStart, lineEnd);
  const character = Math.max(0, Math.min(position.character, lineText.length));
  return lineStart + snapToCodePoint(lineText, character);
}

/** Offset in raw text → LSP position (CRLF counts as one break; `\r` is not a character). */
export function rawOffsetToPosition(text: string, offset: number): Position {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  LINE_BREAK.lastIndex = 0;
  for (let match = LINE_BREAK.exec(text); match; match = LINE_BREAK.exec(text)) {
    const breakEnd = match.index + match[0].length;
    if (breakEnd > clamped) {
      // Offset inside the line or inside the terminator: clamp to line end.
      LINE_BREAK.lastIndex = 0;
      return { line, character: Math.min(clamped, match.index) - lineStart };
    }
    line++;
    lineStart = breakEnd;
  }
  LINE_BREAK.lastIndex = 0;
  return { line, character: clamped - lineStart };
}

/** UTF-16 column → Unicode code point column (TeX/SyncTeX tools may count code points). */
export function utf16ToCodePointColumn(lineText: string, character: number): number {
  return Array.from(lineText.slice(0, snapToCodePoint(lineText, Math.min(character, lineText.length)))).length;
}

/** Unicode code point column → UTF-16 column. */
export function codePointToUtf16Column(lineText: string, codePoints: number): number {
  let units = 0;
  let count = 0;
  for (const ch of lineText) {
    if (count >= codePoints) break;
    units += ch.length;
    count++;
  }
  return units;
}

/** Editor line (0-based) → TeX line (1-based), and back. */
export const toTexLine = (line0: number) => line0 + 1;
export const fromTexLine = (line1: number) => Math.max(0, line1 - 1);
