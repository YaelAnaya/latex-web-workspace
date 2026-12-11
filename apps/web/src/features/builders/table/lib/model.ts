export const ALIGN = { LEFT: 'l', CENTER: 'c', RIGHT: 'r' } as const;
export type Align = (typeof ALIGN)[keyof typeof ALIGN];

export const BORDER = { NONE: 'none', ALL: 'all', BOOKTABS: 'booktabs' } as const;
export type Border = (typeof BORDER)[keyof typeof BORDER];

export const OUTPUT = { TABULAR: 'tabular', TABLE: 'table' } as const;
export type Output = (typeof OUTPUT)[keyof typeof OUTPUT];

export interface TableCell {
  text: string;
  /** Raw LaTeX: emitted verbatim, never escaped. */
  raw: boolean;
}

export interface TableModel {
  rows: readonly (readonly TableCell[])[];
  columns: readonly Align[];
  headerRow: boolean;
  border: Border;
  caption: string;
  label: string;
  output: Output;
}

export const MAX_ROWS = 50;
export const MAX_COLUMNS = 20;

const emptyCell = (): TableCell => ({ text: '', raw: false });

export function createTable(rows: number, columns: number, border: Border = BORDER.ALL): TableModel {
  return {
    rows: Array.from({ length: rows }, () => Array.from({ length: columns }, emptyCell)),
    columns: Array.from({ length: columns }, () => ALIGN.LEFT),
    headerRow: true,
    border,
    caption: '',
    label: '',
    output: OUTPUT.TABLE,
  };
}

export const rowCount = (model: TableModel) => model.rows.length;
export const columnCount = (model: TableModel) => model.columns.length;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function setCell(model: TableModel, row: number, column: number, patch: Partial<TableCell>): TableModel {
  return {
    ...model,
    rows: model.rows.map((cells, r) => (r === row ? cells.map((cell, c) => (c === column ? { ...cell, ...patch } : cell)) : cells)),
  };
}

export function setAlign(model: TableModel, column: number, align: Align): TableModel {
  return { ...model, columns: model.columns.map((current, c) => (c === column ? align : current)) };
}

/** Inserts an empty row at `index` (0..rows). */
export function insertRow(model: TableModel, index: number): TableModel {
  if (rowCount(model) >= MAX_ROWS) return model;
  const at = clamp(index, 0, rowCount(model));
  const row = Array.from({ length: columnCount(model) }, emptyCell);
  return { ...model, rows: [...model.rows.slice(0, at), row, ...model.rows.slice(at)] };
}

export function removeRow(model: TableModel, index: number): TableModel {
  if (rowCount(model) <= 1 || index < 0 || index >= rowCount(model)) return model;
  return { ...model, rows: model.rows.filter((_, r) => r !== index) };
}

/** Inserts an empty column at `index` (0..columns), inheriting the neighbour's alignment. */
export function insertColumn(model: TableModel, index: number): TableModel {
  if (columnCount(model) >= MAX_COLUMNS) return model;
  const at = clamp(index, 0, columnCount(model));
  const align = model.columns[Math.max(0, at - 1)] ?? ALIGN.LEFT;
  return {
    ...model,
    columns: [...model.columns.slice(0, at), align, ...model.columns.slice(at)],
    rows: model.rows.map((cells) => [...cells.slice(0, at), emptyCell(), ...cells.slice(at)]),
  };
}

export function removeColumn(model: TableModel, index: number): TableModel {
  if (columnCount(model) <= 1 || index < 0 || index >= columnCount(model)) return model;
  return {
    ...model,
    columns: model.columns.filter((_, c) => c !== index),
    rows: model.rows.map((cells) => cells.filter((_, c) => c !== index)),
  };
}

/** Grows or shrinks to the requested size (clamped to limits); new cells are empty. */
export function resizeTable(model: TableModel, rows: number, columns: number): TableModel {
  const targetRows = clamp(Math.trunc(rows) || 1, 1, MAX_ROWS);
  const targetColumns = clamp(Math.trunc(columns) || 1, 1, MAX_COLUMNS);
  let next = model;
  while (columnCount(next) > targetColumns) next = removeColumn(next, columnCount(next) - 1);
  while (columnCount(next) < targetColumns) next = insertColumn(next, columnCount(next));
  while (rowCount(next) > targetRows) next = removeRow(next, rowCount(next) - 1);
  while (rowCount(next) < targetRows) next = insertRow(next, rowCount(next));
  return next;
}

const hasContent = (cell: TableCell) => cell.text.trim() !== '';

export const rowHasData = (model: TableModel, row: number) => (model.rows[row] ?? []).some(hasContent);
export const columnHasData = (model: TableModel, column: number) => model.rows.some((cells) => cells[column] && hasContent(cells[column]));

/** True when shrinking to the given size would discard non-empty cells. */
export function resizeLosesData(model: TableModel, rows: number, columns: number): boolean {
  return model.rows.some((cells, r) => cells.some((cell, c) => hasContent(cell) && (r >= rows || c >= columns)));
}
