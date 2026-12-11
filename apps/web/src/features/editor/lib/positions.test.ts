import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  codePointToUtf16Column,
  fromTexLine,
  offsetToPosition,
  offsetsToRange,
  positionToOffset,
  positionToRawOffset,
  rangeToOffsets,
  rawOffsetToPosition,
  toTexLine,
  utf16ToCodePointColumn,
} from './positions';
import { decodeText } from './text-format';

const doc = (s: string) => Text.of(s.split('\n'));

describe('CodeMirror offset ⇄ LSP position (UTF-16, 0-based)', () => {
  it('converts ASCII positions both ways', () => {
    const d = doc('\\section{A}\nhello\n');
    expect(offsetToPosition(d, 0)).toEqual({ line: 0, character: 0 });
    expect(offsetToPosition(d, 12)).toEqual({ line: 1, character: 0 });
    expect(offsetToPosition(d, 14)).toEqual({ line: 1, character: 2 });
    expect(offsetToPosition(d, d.length)).toEqual({ line: 2, character: 0 });
    for (let o = 0; o <= d.length; o++) expect(positionToOffset(d, offsetToPosition(d, o))).toBe(o);
  });

  it('counts astral characters as two UTF-16 units', () => {
    // 𝛼 (U+1D6FC) and 😀 are surrogate pairs; é is BMP.
    const d = doc('é𝛼x\n😀 = $\\alpha$');
    expect(offsetToPosition(d, 3)).toEqual({ line: 0, character: 3 }); // after é𝛼
    expect(positionToOffset(d, { line: 0, character: 4 })).toBe(4); // x end
    expect(offsetToPosition(d, d.line(2).from + 2)).toEqual({ line: 1, character: 2 }); // after 😀
    const text = d.toString();
    const splitsPair = (o: number) => /[\uDC00-\uDFFF]/.test(text[o] ?? '') && /[\uD800-\uDBFF]/.test(text[o - 1] ?? '');
    for (let o = 0; o <= d.length; o++) {
      if (!splitsPair(o)) expect(positionToOffset(d, offsetToPosition(d, o))).toBe(o);
    }
  });

  it('never splits a surrogate pair when the position points inside one', () => {
    const d = doc('a😀b');
    expect(positionToOffset(d, { line: 0, character: 2 })).toBe(1);
  });

  it('clamps out-of-range lines and characters per the LSP spec', () => {
    const d = doc('ab\ncd');
    expect(positionToOffset(d, { line: 0, character: 99 })).toBe(2);
    expect(positionToOffset(d, { line: 9, character: 0 })).toBe(d.length);
    expect(positionToOffset(d, { line: -1, character: 3 })).toBe(0);
    expect(offsetToPosition(d, 999)).toEqual({ line: 1, character: 2 });
  });

  it('converts end-exclusive ranges and normalises reversed ones', () => {
    const d = doc('\\cite{knuth}\n');
    const r = offsetsToRange(d, 6, 11);
    expect(r).toEqual({ start: { line: 0, character: 6 }, end: { line: 0, character: 11 } });
    expect(rangeToOffsets(d, r)).toEqual({ from: 6, to: 11 });
    expect(rangeToOffsets(d, { start: r.end, end: r.start })).toEqual({ from: 6, to: 11 });
  });

  it('CRLF disk text and the LF editor buffer agree on positions', () => {
    const disk = 'línea 1\r\n\\begin{document}\r\n😀 x\r\n';
    const { text } = decodeText(disk);
    const d = doc(text);
    const pos = { line: 2, character: 3 };
    const cmOffset = positionToOffset(d, pos);
    const rawOffset = positionToRawOffset(disk, pos);
    expect(d.sliceString(cmOffset, cmOffset + 1)).toBe('x');
    expect(disk[rawOffset]).toBe('x');
    expect(rawOffsetToPosition(disk, rawOffset)).toEqual(pos);
    // An offset on the \r of a CRLF clamps to the end of that line, not into the next.
    const crIndex = disk.indexOf('\r');
    expect(rawOffsetToPosition(disk, crIndex)).toEqual({ line: 0, character: 7 });
    expect(rawOffsetToPosition(disk, crIndex + 1)).toEqual({ line: 0, character: 7 });
    expect(rawOffsetToPosition(disk, crIndex + 2)).toEqual({ line: 1, character: 0 });
  });

  it('handles lone CR line breaks in raw text', () => {
    const raw = 'a\rb\nc';
    expect(positionToRawOffset(raw, { line: 1, character: 0 })).toBe(2);
    expect(positionToRawOffset(raw, { line: 2, character: 1 })).toBe(5);
    expect(rawOffsetToPosition(raw, 4)).toEqual({ line: 2, character: 0 });
  });

  it('maps UTF-16 columns to code point columns and back', () => {
    const line = 'x😀y𝛼z';
    expect(utf16ToCodePointColumn(line, 3)).toBe(2); // after 😀
    expect(utf16ToCodePointColumn(line, 2)).toBe(1); // inside pair → snapped
    expect(codePointToUtf16Column(line, 2)).toBe(3);
    expect(codePointToUtf16Column(line, 4)).toBe(6);
  });

  it('converts editor lines to 1-based TeX lines', () => {
    expect(toTexLine(0)).toBe(1);
    expect(fromTexLine(1)).toBe(0);
    expect(fromTexLine(0)).toBe(0);
  });
});
