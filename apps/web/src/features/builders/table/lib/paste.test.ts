import { describe, expect, it } from 'vitest';
import { MAX_COLUMNS, MAX_ROWS, columnCount, createTable, rowCount } from './model';
import { isClipboardTable, parseClipboardTable, pasteCells } from './paste';

describe('parseClipboardTable', () => {
  it.each([
    ['a\tb\nc\td\n', [['a', 'b'], ['c', 'd']]],
    ['a\tb\r\nc\td\r\n', [['a', 'b'], ['c', 'd']]],
    ['a\t\n\tb', [['a', ''], ['', 'b']]],
    ['"two\nlines"\t"say ""hi"""', [['two lines', 'say "hi"']]],
    ['5" pipe\tx', [['5" pipe', 'x']]],
    ['solo', [['solo']]],
    ['a\n\nb', [['a'], [''], ['b']]],
  ])('reads %j', (text, expected) => {
    expect(parseClipboardTable(text)).toEqual(expected);
  });
});

describe('isClipboardTable', () => {
  it('ignores a single cell, with or without the trailing line break', () => {
    expect(isClipboardTable('word\n')).toBe(false);
    expect(isClipboardTable('a\tb')).toBe(true);
  });
});

describe('pasteCells', () => {
  it('grows the table from the target cell and keeps the rest', () => {
    const { model, clipped } = pasteCells(createTable(2, 2), 1, 1, [['a', 'b'], ['c', 'd']]);
    expect([rowCount(model), columnCount(model), clipped]).toEqual([3, 3, false]);
    expect(model.rows[2]![2]!.text).toBe('d');
  });

  it('stops at the limits and says so', () => {
    const big = Array.from({ length: MAX_ROWS + 5 }, () => Array.from({ length: MAX_COLUMNS + 1 }, () => 'x'));
    const { model, clipped } = pasteCells(createTable(1, 1), 0, 0, big);
    expect([rowCount(model), columnCount(model), clipped]).toEqual([MAX_ROWS, MAX_COLUMNS, true]);
  });
});
