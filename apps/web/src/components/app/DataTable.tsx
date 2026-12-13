import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export interface DataColumn<T> {
  id: string;
  header: string;
  icon?: LucideIcon;
  cell: (row: T) => ReactNode;
  /** Width/alignment utilities for the whole column. */
  className?: string;
  align?: 'left' | 'right';
}

export interface DataTableProps<T> {
  ariaLabel: string;
  rows: readonly T[];
  columns: readonly DataColumn<T>[];
  getRowId: (row: T) => string;
  /** Accessible name of a row (checkbox and actions labels). */
  getRowLabel: (row: T) => string;
  /** Row click (outside links, buttons and inputs). */
  onOpen?: (row: T) => void;
  selection?: ReadonlySet<string>;
  onSelectionChange?: (next: Set<string>) => void;
  /** Trailing cell, usually a row actions menu. */
  rowActions?: (row: T) => ReactNode;
  /** Last row spanning every column ("+ New project"). */
  footer?: ReactNode;
  /** Shown instead of rows when there are none. */
  empty?: ReactNode;
  loading?: boolean;
}

const INTERACTIVE = 'a, button, input, label, [role="menuitem"], [role="checkbox"]';
/* Square, hairline grid: vertical and horizontal dividers, like a sheet (refs 11 and 12). */
const cellBase = 'h-11 border-r border-b border-border px-3 align-middle last:border-r-0';

/**
 * Root-view table: number gutter, optional selection column, icon headers, sticky header row,
 * trailing actions and an "add" footer row. Purely presentational: sorting and filtering happen
 * in the view.
 */
export function DataTable<T>({
  ariaLabel,
  rows,
  columns,
  getRowId,
  getRowLabel,
  onOpen,
  selection,
  onSelectionChange,
  rowActions,
  footer,
  empty,
  loading = false,
}: DataTableProps<T>) {
  const { t } = useTranslation();
  const selectable = !!selection && !!onSelectionChange;
  const ids = rows.map(getRowId);
  const allSelected = selectable && ids.length > 0 && ids.every((id) => selection!.has(id));
  const someSelected = selectable && !allSelected && ids.some((id) => selection!.has(id));
  const span = columns.length + 1 + (selectable ? 1 : 0) + (rowActions ? 1 : 0);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selection);
    if (on) next.add(id);
    else next.delete(id);
    onSelectionChange?.(next);
  };

  return (
    <table aria-label={ariaLabel} className="w-full border-separate border-spacing-0 text-[13px]">
      <thead className="sticky top-0 z-10 bg-surface text-left text-[12px] text-muted-foreground">
        <tr>
          <th scope="col" className={cn(cellBase, 'h-9 w-12 text-center font-normal')}>
            <span className="sr-only">{t('views.rowNumber')}</span>#
          </th>
          {selectable && (
            <th scope="col" className={cn(cellBase, 'h-9 w-10 px-0 text-center')}>
              <Checkbox
                aria-label={t('views.selectAll')}
                checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                onCheckedChange={(v) => onSelectionChange!(v === true ? new Set(ids) : new Set())}
              />
            </th>
          )}
          {columns.map(({ id, header, icon: Icon, className, align }) => (
            <th key={id} scope="col" className={cn(cellBase, 'h-9 font-normal whitespace-nowrap', align === 'right' && 'text-right', className)}>
              <span className="inline-flex items-center gap-1.5">
                {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
                {header}
              </span>
            </th>
          ))}
          {rowActions && (
            <th scope="col" className={cn(cellBase, 'h-9 w-12')}>
              <span className="sr-only">{t('views.rowActions', { name: '' })}</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {loading &&
          [0, 1, 2].map((i) => (
            <tr key={`s${i}`}>
              <td colSpan={span} className={cellBase}>
                <Skeleton className="h-4 w-1/3" />
              </td>
            </tr>
          ))}
        {!loading && rows.length === 0 && empty && (
          <tr>
            <td colSpan={span} className="border-b border-border px-3 py-14 text-center">
              {empty}
            </td>
          </tr>
        )}
        {!loading &&
          rows.map((row, index) => {
            const id = getRowId(row);
            const selected = selectable && selection!.has(id);
            return (
              <tr
                key={id}
                aria-selected={selectable ? selected : undefined}
                onClick={(e) => {
                  if (!onOpen || (e.target as HTMLElement).closest(INTERACTIVE)) return;
                  onOpen(row);
                }}
                className={cn('group', onOpen && 'cursor-default', selected ? 'bg-primary/[0.06]' : 'hover:bg-muted/60')}
              >
                <td className={cn(cellBase, 'w-12 text-center text-[12px] text-muted-foreground tabular-nums')}>{index + 1}</td>
                {selectable && (
                  <td className={cn(cellBase, 'w-10 px-0 text-center')}>
                    <Checkbox aria-label={t('views.selectRow', { name: getRowLabel(row) })} checked={selected} onCheckedChange={(v) => toggle(id, v === true)} />
                  </td>
                )}
                {columns.map(({ id: col, cell, className, align }) => (
                  <td key={col} className={cn(cellBase, align === 'right' && 'text-right', className)}>
                    {cell(row)}
                  </td>
                ))}
                {rowActions && <td className={cn(cellBase, 'w-12 px-1.5 text-center')}>{rowActions(row)}</td>}
              </tr>
            );
          })}
        {footer && !loading && (
          <tr>
            <td colSpan={span} className="h-11 border-b border-border px-0">
              {footer}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/** "+ Add row" footer action (ref 12). */
export function DataTableFooterButton({ icon: Icon, children, className, ...props }: { icon: LucideIcon } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'flex h-11 w-full items-center gap-2 pl-[60px] text-left text-muted-foreground transition-colors duration-100 hover:bg-muted/60 hover:text-foreground focus-visible:bg-muted focus-visible:outline-none',
        className,
      )}
    >
      <Icon aria-hidden className="size-4" />
      {children}
    </button>
  );
}
