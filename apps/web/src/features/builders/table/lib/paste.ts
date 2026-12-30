import { MAX_COLUMNS, MAX_ROWS, columnCount, resizeTable, rowCount, setCell, type TableModel } from './model';

/** Spreadsheet clipboard text (tab-separated, quoted when a cell holds tabs or line breaks) as rows of cells. */
export function parseClipboardTable(text: string): string[][] {
  const rows: string[][] = [[]];
  // A cell at the start or after a separator: quoted, or anything up to the next separator.
  const cell = /(?:"((?:[^"]|"")*)"(?=[\t\r\n]|$)|([^\t\r\n]*))(\t|\r\n|\r|\n|$)/gy;
  const source = text.replace(/[\r\n]+$/, '');
  while (cell.lastIndex <= source.length) {
    const match = cell.exec(source);
    if (!match) break;
    rows.at(-1)!.push((match[1]?.replace(/""/g, '"') ?? match[2] ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim());
    if (match[3] === '') break;
    if (match[3] !== '\t') rows.push([]);
  }
  return rows;
}

/** More than one cell: anything else is an ordinary text paste. */
export const isClipboardTable = (text: string) => /[\t\r\n]/.test(text.trim());

/** Writes the cells from (row, column), growing the table up to its limits. */
export function pasteCells(model: TableModel, row: number, column: number, cells: readonly (readonly string[])[]): { model: TableModel; clipped: boolean } {
  const bottom = row + cells.length;
  const right = column + Math.max(...cells.map((line) => line.length));
  let next = resizeTable(model, Math.max(rowCount(model), bottom), Math.max(columnCount(model), right));
  cells.forEach((line, r) =>
    line.forEach((text, c) => {
      next = setCell(next, row + r, column + c, { text });
    }),
  );
  return { model: next, clipped: bottom > MAX_ROWS || right > MAX_COLUMNS };
}
