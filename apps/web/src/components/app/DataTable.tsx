import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { RowContextMenu } from './menu/ActionMenu';
import type { MenuEntry } from './menu/menu-entries';
import { EmptyState } from './states/EmptyState';
import type { IllustrationKind } from './states/Illustration';
import { SkeletonTableRows } from './states/Skeletons';
import { PAGE_SIZES, type Pagination } from './use-pagination';

export interface DataColumn<T> {
  id: string;
  header: string;
  icon?: LucideIcon;
  cell: (row: T) => ReactNode;
  /** Width/alignment utilities for the whole column. */
  className?: string;
  align?: 'left' | 'right';
}

/** Empty table: an illustrated state (illustration, title, description, first actions). */
export interface DataTableEmpty {
  title: string;
  description?: string;
  actions?: ReactNode;
  illustration?: IllustrationKind;
  /** false for "no match" or a failed load: one quiet line instead of the illustration. */
  ghost?: boolean;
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
  /** Trailing cell, usually a row actions menu; shown on hover/focus. */
  rowActions?: (row: T) => ReactNode;
  /** Right-click menu of a row (usually the same entries as its ••• menu). */
  rowMenu?: (row: T) => MenuEntry[];
  empty?: DataTableEmpty;
  loading?: boolean;
}

const INTERACTIVE = 'a, button, input, label, [role="menuitem"], [role="checkbox"]';
/* Dense ledger rows: horizontal hairlines only. */
const cellBase = 'h-8 border-b border-border/70 px-3 align-middle';

/**
 * Root-view table (Ledger): selection column, sticky header, 32px rows, trailing actions revealed
 * on hover. Purely presentational: tabs, filtering, sorting and paging happen in the view.
 */
export function DataTable<T>({ ariaLabel, rows, columns, getRowId, getRowLabel, onOpen, selection, onSelectionChange, rowActions, rowMenu, empty, loading = false }: DataTableProps<T>) {
  const { t } = useTranslation();
  const selectable = !!selection && !!onSelectionChange;
  const ids = rows.map(getRowId);
  const allSelected = selectable && ids.length > 0 && ids.every((id) => selection!.has(id));
  const someSelected = selectable && !allSelected && ids.some((id) => selection!.has(id));
  const span = columns.length + (selectable ? 1 : 0) + (rowActions ? 1 : 0);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selection);
    if (on) next.add(id);
    else next.delete(id);
    onSelectionChange?.(next);
  };

  return (
    <table aria-label={ariaLabel} className="w-full border-separate border-spacing-0 text-[13px]">
      <thead className="sticky top-0 z-10 bg-background text-left text-[12px] text-muted-foreground">
        <tr>
          {selectable && (
            <th scope="col" className={cn(cellBase, 'w-10 border-border pr-0 pl-4')}>
              <Checkbox
                aria-label={t('views.selectAll')}
                disabled={ids.length === 0}
                checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                onCheckedChange={(v) => onSelectionChange!(v === true ? new Set(ids) : new Set())}
              />
            </th>
          )}
          {columns.map(({ id, header, className, align }) => (
            <th key={id} scope="col" className={cn(cellBase, 'border-border font-normal whitespace-nowrap', align === 'right' && 'text-right', className)}>
              {header}
            </th>
          ))}
          {rowActions && (
            <th scope="col" className={cn(cellBase, 'w-10 border-border')}>
              <span className="sr-only">{t('views.rowActions', { name: '' })}</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {loading && <SkeletonTableRows columns={columns} selectable={selectable} actions={!!rowActions} cellClass={cellBase} />}
        {!loading && rows.length === 0 && empty && <EmptyRows empty={empty} span={span} />}
        {!loading &&
          rows.map((row) => {
            const id = getRowId(row);
            const selected = selectable && selection!.has(id);
            const tr = (
              <tr
                key={id}
                aria-selected={selectable ? selected : undefined}
                onClick={(e) => {
                  if (!onOpen || (e.target as HTMLElement).closest(INTERACTIVE)) return;
                  onOpen(row);
                }}
                className={cn('group', onOpen && 'cursor-default', selected ? 'bg-primary/[0.06]' : 'hover:bg-surface data-[state=open]:bg-surface')}
              >
                {selectable && (
                  <td className={cn(cellBase, 'w-10 pr-0 pl-4')}>
                    <Checkbox aria-label={t('views.selectRow', { name: getRowLabel(row) })} checked={selected} onCheckedChange={(v) => toggle(id, v === true)} />
                  </td>
                )}
                {columns.map(({ id: col, cell, className, align }) => (
                  <td key={col} className={cn(cellBase, align === 'right' && 'text-right', className)}>
                    {cell(row)}
                  </td>
                ))}
                {rowActions && (
                  <td className={cn(cellBase, 'w-10 px-1 text-center')}>
                    <span className="inline-flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">{rowActions(row)}</span>
                  </td>
                )}
              </tr>
            );
            return rowMenu ? (
              <RowContextMenu key={id} entries={() => rowMenu(row)}>
                {tr}
              </RowContextMenu>
            ) : (
              tr
            );
          })}
      </tbody>
    </table>
  );
}

function EmptyRows({ empty, span }: { empty: DataTableEmpty; span: number }) {
  if (empty.ghost === false) {
    return (
      <tr>
        <td colSpan={span} className="px-4 py-6 text-muted-foreground">
          {empty.title}
        </td>
      </tr>
    );
  }
  return (
    <tr>
      <td colSpan={span}>
        <EmptyState illustration={empty.illustration ?? 'projects'} title={empty.title} description={empty.description} actions={empty.actions} />
      </td>
    </tr>
  );
}

/** Bottom bar: selection count, rows per page, page position and pager (Ledger). */
export function DataTableFooter({ selected, total, pagination }: { selected: number; total: number; pagination: Pagination }) {
  const { t } = useTranslation();
  const { page, pageCount, pageSize, setPage, setPageSize } = pagination;
  const pager: { icon: LucideIcon; label: string; to: number; disabled: boolean }[] = [
    { icon: ChevronsLeftIcon, label: t('views.page.first'), to: 0, disabled: page === 0 },
    { icon: ChevronLeftIcon, label: t('views.page.previous'), to: page - 1, disabled: page === 0 },
    { icon: ChevronRightIcon, label: t('views.page.next'), to: page + 1, disabled: page >= pageCount - 1 },
    { icon: ChevronsRightIcon, label: t('views.page.last'), to: pageCount - 1, disabled: page >= pageCount - 1 },
  ];
  return (
    <footer className="flex h-10 shrink-0 items-center gap-3 border-t border-border bg-background px-4 text-[12px] text-muted-foreground tabular-nums">
      <span aria-live="polite">{t('views.selectedOf', { selected, count: total })}</span>
      <span className="flex-1" />
      <span>{t('views.page.size')}</span>
      <DropdownMenu>
        <DropdownMenuTrigger className="flex h-7 items-center gap-1 border border-border px-2 text-foreground outline-none hover:bg-muted focus-visible:border-ring data-[state=open]:bg-muted" aria-label={`${t('views.page.size')}: ${pageSize}`}>
          {pageSize}
          <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-20">
          <DropdownMenuRadioGroup value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))}>
            {PAGE_SIZES.map((n) => (
              <DropdownMenuRadioItem key={n} value={String(n)}>
                {n}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span>{t('views.page.position', { page: page + 1, count: pageCount })}</span>
      <span className="flex">
        {pager.map(({ icon: Icon, label, to, disabled }) => (
          <button key={label} type="button" aria-label={label} disabled={disabled} onClick={() => setPage(to)} className="grid size-7 place-items-center text-foreground outline-none hover:bg-muted focus-visible:bg-muted disabled:text-muted-foreground/50 disabled:hover:bg-transparent">
            <Icon aria-hidden strokeWidth={1.5} className="size-4" />
          </button>
        ))}
      </span>
    </footer>
  );
}
