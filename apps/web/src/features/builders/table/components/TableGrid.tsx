import { tableFeatures, useTable } from '@tanstack/react-table';
import { AlignCenterIcon, AlignLeftIcon, AlignRightIcon, ChevronDownIcon, PlusIcon } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Toggle } from '@/components/ui/toggle';
import { cn } from '@/lib/utils';
import { ALIGN, MAX_COLUMNS, MAX_ROWS, columnCount, insertColumn, insertRow, rowCount, setAlign, setCell, type Align, type TableCell } from '../lib/model';
import { isClipboardTable } from '../lib/paste';
import type { TableDraft } from '../use-table-draft';
import { TEXT_ALIGN } from './text-align';

const ALIGN_ICON = { [ALIGN.LEFT]: AlignLeftIcon, [ALIGN.CENTER]: AlignCenterIcon, [ALIGN.RIGHT]: AlignRightIcon } as const;
const ALIGN_ORDER: readonly Align[] = [ALIGN.LEFT, ALIGN.CENTER, ALIGN.RIGHT];
const HANDLE = 'flex w-full items-center justify-center text-[12px] text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground data-open:bg-muted';
const ADD = 'grid place-items-center text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

const features = tableFeatures({});

/**
 * Editable grid (WAI-ARIA grid pattern, roving tabindex) whose row and column headers hold the actions
 * on that row or column. Arrows move between cells (left/right at the text edges); Tab walks the cells
 * and leaves at the ends; Enter moves down and adds a row after the last one. Escape closes the dialog.
 */
export function TableGrid({ draft }: { draft: TableDraft }) {
  const { t } = useTranslation();
  const { model, update } = draft;
  const gridRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState({ row: 0, column: 0 });
  const rows = rowCount(model);
  const columns = columnCount(model);
  const defs = useMemo(() => Array.from({ length: columns }, (_, i) => ({ id: String(i), accessorFn: (cells: readonly TableCell[]) => cells[i] })), [columns]);
  const table = useTable({ features, columns: defs, data: model.rows });
  const active = { row: Math.min(focused.row, rows - 1), column: Math.min(focused.column, columns - 1) };
  const activeCell = model.rows[active.row]![active.column]!;
  const position = { row: active.row + 1, column: active.column + 1 };
  const template = { gridTemplateColumns: `2rem repeat(${columns}, minmax(8rem, 1fr))` };

  const focusCell = (row: number, column: number) => {
    const input = gridRef.current?.querySelector<HTMLInputElement>(`[data-cell="${row}-${column}"]`);
    input?.focus();
    input?.select();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, row: number, column: number) => {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const { selectionStart, selectionEnd, value } = event.currentTarget;
    const move = (r: number, c: number) => {
      event.preventDefault();
      focusCell(r, c);
    };
    switch (event.key) {
      case 'ArrowUp':
        if (row > 0) move(row - 1, column);
        break;
      case 'ArrowDown':
        if (row < rows - 1) move(row + 1, column);
        break;
      case 'ArrowLeft':
        if (column > 0 && selectionStart === 0 && selectionEnd === 0) move(row, column - 1);
        break;
      case 'ArrowRight':
        if (column < columns - 1 && selectionStart === value.length && selectionEnd === value.length) move(row, column + 1);
        break;
      case 'Enter':
        event.preventDefault();
        if (event.shiftKey) focusCell(Math.max(0, row - 1), column);
        else {
          if (row === rows - 1) flushSync(() => update(insertRow(model, rows)));
          focusCell(row + 1, column);
        }
        break;
      case 'Tab': {
        const index = row * columns + column + (event.shiftKey ? -1 : 1);
        if (index >= 0 && index < rows * columns) move(Math.floor(index / columns), index % columns);
        break;
      }
    }
  };

  return (
    <>
      {/* The whole text of the active cell, which its column may not fit. */}
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-4">
        <span aria-hidden className="w-12 shrink-0 text-[12px] whitespace-nowrap text-muted-foreground tabular-nums">
          {position.row} × {position.column}
        </span>
        <input
          aria-label={t('builders.table.activeCell', position)}
          value={activeCell.text}
          placeholder={t('builders.table.cellPlaceholder')}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => update(setCell(model, active.row, active.column, { text: event.target.value }))}
          className={cn('h-7 min-w-0 flex-1 bg-transparent text-[13px] text-ellipsis outline-none placeholder:text-muted-foreground', activeCell.raw && 'font-mono')}
        />
        <Toggle
          size="sm"
          variant="outline"
          pressed={activeCell.raw}
          onPressedChange={(raw) => update(setCell(model, active.row, active.column, { raw }))}
          aria-label={t('builders.table.rawToggle', position)}
          title={t('builders.table.rawToggle', position)}
        >
          {t('builders.table.raw')}
        </Toggle>
      </div>
      <div className="builder-scroll min-h-0 flex-1 bg-surface p-4">
        <div className="grid w-max min-w-full grid-cols-[minmax(0,1fr)_1.75rem] gap-1">
          <div ref={gridRef} role="grid" aria-label={t('builders.table.grid')} aria-rowcount={rows + 1} aria-colcount={columns + 1}>
            <div role="row" aria-rowindex={1} className="grid" style={template}>
              <span role="gridcell" />
              {table.getAllLeafColumns().map(({ id }) => {
                const column = Number(id);
                const align = model.columns[column]!;
                const Icon = ALIGN_ICON[align];
                return (
                  <div key={column} role="columnheader">
                    <DropdownMenu>
                      <DropdownMenuTrigger aria-label={t('builders.table.columnMenu', { column: column + 1 })} className={cn(HANDLE, 'h-7 gap-1.5', column === active.column && 'text-foreground')}>
                        <Icon aria-hidden className="size-3.5" /> {column + 1} <ChevronDownIcon aria-hidden className="size-3" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="w-52">
                        <DropdownMenuRadioGroup value={align} onValueChange={(value) => update(setAlign(model, column, value as Align))}>
                          {ALIGN_ORDER.map((value) => (
                            <DropdownMenuRadioItem key={value} value={value}>
                              {t(`builders.table.align.${value}`)}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem disabled={columns >= MAX_COLUMNS} onSelect={() => update(insertColumn(model, column))}>
                          {t('builders.table.insertLeft')}
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={columns >= MAX_COLUMNS} onSelect={() => update(insertColumn(model, column + 1))}>
                          {t('builders.table.insertRight')}
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" disabled={columns <= 1} onSelect={() => draft.deleteColumn(column)}>
                          {t('builders.table.deleteColumn')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                );
              })}
            </div>
            {table.getRowModel().rows.map(({ index: row, original: cells }) => (
              <div key={row} role="row" aria-rowindex={row + 2} className="grid" style={template}>
                <div role="rowheader">
                  <DropdownMenu>
                    <DropdownMenuTrigger aria-label={t('builders.table.rowMenu', { row: row + 1 })} className={cn(HANDLE, 'h-9', row === active.row && 'text-foreground')}>
                      {row + 1}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="right" align="start" className="w-44">
                      <DropdownMenuItem disabled={rows >= MAX_ROWS} onSelect={() => update(insertRow(model, row))}>
                        {t('builders.table.insertAbove')}
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={rows >= MAX_ROWS} onSelect={() => update(insertRow(model, row + 1))}>
                        {t('builders.table.insertBelow')}
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" disabled={rows <= 1} onSelect={() => draft.deleteRow(row)}>
                        {t('builders.table.deleteRow')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {cells.map((cell, column) => (
                  <div key={column} role="gridcell" className="h-9">
                    <input
                      data-cell={`${row}-${column}`}
                      value={cell.text}
                      autoFocus={row === 0 && column === 0}
                      tabIndex={row === active.row && column === active.column ? 0 : -1}
                      spellCheck={false}
                      autoComplete="off"
                      aria-label={t(cell.raw ? 'builders.table.cellRawLabel' : 'builders.table.cellLabel', { row: row + 1, column: column + 1 })}
                      onFocus={() => setFocused({ row, column })}
                      onChange={(event) => update(setCell(model, row, column, { text: event.target.value }))}
                      onKeyDown={(event) => onKeyDown(event, row, column)}
                      onPaste={(event) => {
                        const text = event.clipboardData.getData('text');
                        if (!isClipboardTable(text)) return;
                        event.preventDefault();
                        draft.pasteAt(row, column, text);
                      }}
                      className={cn(
                        // Overlapping borders draw single lines between cells.
                        'relative -mt-px -ml-px h-[calc(100%+1px)] w-[calc(100%+1px)] min-w-0 border bg-background px-2.5 text-[13px] text-ellipsis outline-none focus:z-10 focus:border-ring focus:ring-1 focus:ring-ring',
                        TEXT_ALIGN[model.columns[column] ?? ALIGN.LEFT],
                        model.headerRow && row === 0 && 'font-semibold',
                        cell.raw && 'bg-muted font-mono',
                      )}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
          <button type="button" aria-label={t('builders.table.addColumn')} title={t('builders.table.addColumn')} disabled={columns >= MAX_COLUMNS} onClick={() => update(insertColumn(model, columns))} className={cn(ADD, 'mt-7')}>
            <PlusIcon className="size-4" />
          </button>
          <button type="button" aria-label={t('builders.table.addRow')} title={t('builders.table.addRow')} disabled={rows >= MAX_ROWS} onClick={() => update(insertRow(model, rows))} className={cn(ADD, 'ml-8 h-7')}>
            <PlusIcon className="size-4" />
          </button>
        </div>
      </div>
    </>
  );
}
