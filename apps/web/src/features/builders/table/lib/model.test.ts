import { describe, expect, it } from 'vitest';
import {
  BORDER,
  MAX_COLUMNS,
  columnCount,
  columnHasData,
  createTable,
  insertColumn,
  insertRow,
  removeColumn,
  removeRow,
  resizeLosesData,
  resizeTable,
  rowCount,
  rowHasData,
  setAlign,
  setCell,
} from './model';

describe('table model', () => {
  it('creates a rectangular grid of empty plain cells', () => {
    const model = createTable(3, 4);
    expect(rowCount(model)).toBe(3);
    expect(columnCount(model)).toBe(4);
    expect(model.rows.every((row) => row.length === 4 && row.every((cell) => cell.text === '' && !cell.raw))).toBe(true);
    expect(model.columns).toEqual(['l', 'l', 'l', 'l']);
    expect(model.border).toBe(BORDER.ALL);
  });

  it('is immutable', () => {
    const model = createTable(2, 2);
    const next = setCell(model, 0, 0, { text: 'x' });
    expect(model.rows[0]?.[0]?.text).toBe('');
    expect(next.rows[0]?.[0]?.text).toBe('x');
    expect(setAlign(model, 1, 'r').columns).toEqual(['l', 'r']);
  });

  it('inserts and removes rows and columns keeping the grid rectangular', () => {
    let model = setCell(createTable(2, 2), 1, 1, { text: 'keep' });
    model = insertRow(model, 1);
    model = insertColumn(model, 0);
    expect(rowCount(model)).toBe(3);
    expect(columnCount(model)).toBe(3);
    expect(model.rows.every((row) => row.length === 3)).toBe(true);
    expect(model.rows[2]?.[2]?.text).toBe('keep');
    model = removeColumn(removeRow(model, 1), 0);
    expect(model.rows[1]?.[1]?.text).toBe('keep');
  });

  it('never removes the last row or column, nor exceeds the column limit', () => {
    const one = createTable(1, 1);
    expect(removeRow(one, 0)).toBe(one);
    expect(removeColumn(one, 0)).toBe(one);
    expect(columnCount(resizeTable(one, 1, MAX_COLUMNS + 10))).toBe(MAX_COLUMNS);
  });

  it('detects data that a shrink or removal would discard', () => {
    const model = setCell(setCell(createTable(3, 3), 2, 2, { text: 'x' }), 0, 1, { text: '  ' });
    expect(resizeLosesData(model, 3, 3)).toBe(false);
    expect(resizeLosesData(model, 2, 3)).toBe(true);
    expect(resizeLosesData(model, 3, 2)).toBe(true);
    expect(rowHasData(model, 0)).toBe(false); // whitespace only
    expect(rowHasData(model, 2)).toBe(true);
    expect(columnHasData(model, 2)).toBe(true);
    expect(columnHasData(model, 0)).toBe(false);
  });
});
