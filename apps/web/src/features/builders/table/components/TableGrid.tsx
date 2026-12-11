import { AlignCenterIcon, AlignLeftIcon, AlignRightIcon } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ALIGN, columnCount, rowCount, type Align, type TableModel } from '../lib/model';

export interface CellPosition {
  row: number;
  column: number;
}

interface TableGridProps {
  model: TableModel;
  active: CellPosition;
  onActiveChange: (position: CellPosition) => void;
  onCellChange: (position: CellPosition, text: string) => void;
  onAlignChange: (column: number, align: Align) => void;
}

const ALIGN_ICON = { [ALIGN.LEFT]: AlignLeftIcon, [ALIGN.CENTER]: AlignCenterIcon, [ALIGN.RIGHT]: AlignRightIcon } as const;
const ALIGN_ORDER: readonly Align[] = [ALIGN.LEFT, ALIGN.CENTER, ALIGN.RIGHT];
const TEXT_ALIGN: Record<Align, string> = { l: 'text-left', c: 'text-center', r: 'text-right' };

/**
 * Editable grid (WAI-ARIA grid pattern, roving tabindex). Arrow up/down move
 * between rows; left/right move between cells at the text edges; Tab and
 * Shift+Tab walk the cells and leave the grid at its first/last cell; Enter
 * moves down (Shift+Enter up). Escape is left alone so the dialog can close.
 */
export function TableGrid({ model, active, onActiveChange, onCellChange, onAlignChange }: TableGridProps) {
  const { t } = useTranslation();
  const gridRef = useRef<HTMLDivElement>(null);
  const rows = rowCount(model);
  const columns = columnCount(model);
  const template = { gridTemplateColumns: `repeat(${columns}, minmax(7rem, 1fr))` };

  const focusCell = (row: number, column: number) => {
    const input = gridRef.current?.querySelector<HTMLInputElement>(`[data-cell="${row}-${column}"]`);
    input?.focus();
    input?.select();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, row: number, column: number) => {
    if (event.nativeEvent.isComposing) return;
    const input = event.currentTarget;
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
        if (column > 0 && input.selectionStart === 0 && input.selectionEnd === 0) move(row, column - 1);
        break;
      case 'ArrowRight':
        if (column < columns - 1 && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) move(row, column + 1);
        break;
      case 'Enter':
        event.preventDefault();
        if (event.shiftKey ? row > 0 : row < rows - 1) focusCell(row + (event.shiftKey ? -1 : 1), column);
        break;
      case 'Tab': {
        const index = row * columns + column + (event.shiftKey ? -1 : 1);
        if (index < 0 || index >= rows * columns) break; // leave the grid
        move(Math.floor(index / columns), index % columns);
        break;
      }
    }
  };

  return (
    <div className="overflow-x-auto pb-1">
      <div className="grid w-max min-w-full gap-1" style={template} role="group" aria-label={t('builders.table.alignmentGroup')}>
        {model.columns.map((align, column) => (
          <div key={column} role="group" aria-label={t('builders.table.columnAlign', { column: column + 1 })} className="flex justify-center gap-0.5">
            {ALIGN_ORDER.map((value) => {
              const Icon = ALIGN_ICON[value];
              return (
                <Button
                  key={value}
                  type="button"
                  variant={align === value ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  aria-pressed={align === value}
                  aria-label={t(`builders.table.align.${value}`)}
                  title={t(`builders.table.align.${value}`)}
                  onClick={() => onAlignChange(column, value)}
                >
                  <Icon />
                </Button>
              );
            })}
          </div>
        ))}
      </div>
      <div ref={gridRef} role="grid" aria-label={t('builders.table.grid')} aria-rowcount={rows} aria-colcount={columns} className="mt-1 flex w-max min-w-full flex-col gap-1">
        {model.rows.map((cells, row) => (
          <div key={row} role="row" aria-rowindex={row + 1} className="grid gap-1" style={template}>
            {cells.map((cell, column) => {
              const isActive = active.row === row && active.column === column;
              const header = model.headerRow && row === 0;
              return (
                <div key={column} role="gridcell" aria-colindex={column + 1}>
                  <input
                    data-cell={`${row}-${column}`}
                    value={cell.text}
                    tabIndex={isActive ? 0 : -1}
                    spellCheck={false}
                    autoComplete="off"
                    aria-label={t(cell.raw ? 'builders.table.cellRawLabel' : 'builders.table.cellLabel', { row: row + 1, column: column + 1 })}
                    onFocus={() => onActiveChange({ row, column })}
                    onChange={(event) => onCellChange({ row, column }, event.target.value)}
                    onKeyDown={(event) => onKeyDown(event, row, column)}
                    className={cn(
                      'h-8 w-full min-w-0 rounded-md border bg-transparent px-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
                      TEXT_ALIGN[model.columns[column] ?? ALIGN.LEFT],
                      header && 'font-semibold',
                      cell.raw ? 'border-dashed border-primary bg-muted/60 font-mono' : 'border-input',
                    )}
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
