import {
  columnSizingFeature,
  columnVisibilityFeature,
  functionalUpdate,
  rowSelectionFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
} from '@tanstack/react-table';
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, ListFilterIcon, type LucideIcon } from 'lucide-react';
import { useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useElementSize } from '@/lib/use-element-size';
import { usePersistentState } from '@/lib/use-persistent-state';
import { cn } from '@/lib/utils';
import { RowContextMenu } from './menu/ActionMenu';
import type { MenuEntry } from './menu/menu-entries';
import { Resizer } from './Resizer';
import { EmptyState } from './states/EmptyState';
import type { IllustrationKind } from './states/Illustration';
import { SkeletonTableRows } from './states/Skeletons';
import { PAGE_SIZES, type Pagination } from './use-pagination';

export interface DataColumn<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Initial width in px. For the `fill` column, the width it never goes below. */
  size: number;
  minSize?: number;
  /** Takes the width the others leave. One per table; it cannot be hidden. */
  fill?: boolean;
  align?: 'left' | 'right';
  /** Its header sorts by the key of the same name. */
  sortable?: boolean;
  /**
   * Order in which columns leave when the table narrows, lowest first. In a table where no column
   * has it, the table scrolls sideways instead.
   */
  yields?: number;
  /** A filter is acting on this column: marked, and the last to leave (it explains missing rows). */
  filtered?: boolean;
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

export interface DataTableProps<T, K extends string> {
  /** Remembers widths and hidden columns in this browser. */
  id: string;
  ariaLabel: string;
  rows: readonly T[];
  columns: readonly DataColumn<T>[];
  getRowId: (row: T) => string;
  /** Accessible name of a row (checkbox and actions labels). */
  getRowLabel: (row: T) => string;
  /** Row click (outside links, buttons and inputs). */
  onOpen?: (row: T) => void;
  /**
   * The row open beside the table, or null. Giving it makes the table a master list: the keyboard
   * walks the rows and ⌘/⇧-click select.
   */
  currentId?: string | null;
  selection: ReadonlySet<string>;
  onSelectionChange: (next: Set<string>) => void;
  sort?: { key: K; dir: 'asc' | 'desc' };
  onSortChange?: (sort: { key: K; dir: 'asc' | 'desc' }) => void;
  /** Trailing cell, usually a row actions menu; shown on hover/focus. */
  rowActions: (row: T) => ReactNode;
  /** Right-click menu of a row (usually the same entries as its ••• menu). */
  rowMenu: (row: T) => MenuEntry[];
  empty?: DataTableEmpty;
  loading?: boolean;
}

const INTERACTIVE = 'a, button, input, label, [role="menuitem"], [role="checkbox"], [role="separator"]';
/* Dense ledger rows: horizontal hairlines only. */
const cellBase = 'h-8 border-b border-border/70 px-3 align-middle';
const CHECK_WIDTH = 44;
const ACTIONS_WIDTH = 48;
const MAX_WIDTH = 640;

/** Rows arrive filtered, sorted and paged by the view; the table owns the column and row models. */
const features = tableFeatures({ columnSizingFeature, columnVisibilityFeature, rowSelectionFeature, rowSortingFeature });

interface Layout {
  sizes: Record<string, number>;
  hidden: string[];
}
const DEFAULT_LAYOUT: Layout = { sizes: {}, hidden: [] };

/** Columns that leave so that the rest fit in `room` px, least important first. */
function yielded<T>(columns: readonly DataColumn<T>[], widthOf: (c: DataColumn<T>) => number, room: number): Set<string> {
  const out = new Set<string>();
  if (room === 0) return out; // not measured yet
  let used = CHECK_WIDTH + ACTIONS_WIDTH + columns.reduce((n, c) => n + widthOf(c), 0);
  const rank = (c: DataColumn<T>) => c.yields! + (c.filtered ? 100 : 0);
  for (const c of columns.filter((x) => x.yields !== undefined).sort((a, b) => rank(a) - rank(b))) {
    if (used <= room) break;
    out.add(c.id);
    used -= widthOf(c);
  }
  return out;
}

/**
 * Root-view table (Ledger) on TanStack Table: selection column, sticky header, 32px rows, columns that
 * can be sorted, resized and hidden (right-click the header), trailing actions revealed on hover.
 */
export function DataTable<T extends RowData, K extends string = string>({ id, ariaLabel, rows, columns, getRowId, getRowLabel, onOpen, currentId, selection, onSelectionChange, sort, onSortChange, rowActions, rowMenu, empty, loading = false }: DataTableProps<T, K>) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const room = useElementSize(box).width;
  const [layout, setLayout] = usePersistentState(`table.${id}`, DEFAULT_LAYOUT);
  /** Where a ⇧-click range starts. */
  const anchor = useRef<string | null>(null);
  const master = currentId !== undefined;

  const widthOf = (c: DataColumn<T>) => (c.fill ? c.size : Math.max(c.minSize ?? 0, layout.sizes[c.id] ?? c.size));
  const wanted = columns.filter((c) => !layout.hidden.includes(c.id));
  const out = yielded(wanted, widthOf, room);
  const byId = new Map(columns.map((c) => [c.id, c]));

  const defs = useMemo(
    () =>
      columns.map(
        (c): ColumnDef<typeof features, T> => ({ id: c.id, accessorFn: (row) => row, size: c.size, minSize: c.minSize ?? 48, maxSize: MAX_WIDTH, enableSorting: !!c.sortable, enableHiding: !c.fill, sortDescFirst: false }),
      ),
    [columns],
  );
  const table = useTable({
    features,
    columns: defs,
    data: rows,
    getRowId,
    state: {
      columnSizing: layout.sizes,
      columnVisibility: Object.fromEntries(columns.map((c) => [c.id, !layout.hidden.includes(c.id) && !out.has(c.id)])),
      rowSelection: Object.fromEntries([...selection].map((rowId) => [rowId, true as const])),
      sorting: sort ? [{ id: sort.key, desc: sort.dir === 'desc' }] : [],
    },
    manualSorting: true,
    enableSortingRemoval: false,
    enableMultiSort: false,
    onRowSelectionChange: (updater) => {
      const next = functionalUpdate(updater, table.state.rowSelection);
      onSelectionChange(new Set(Object.keys(next).filter((rowId) => next[rowId])));
    },
    onSortingChange: (updater) => {
      const [next] = functionalUpdate(updater, table.state.sorting);
      if (next) onSortChange?.({ key: next.id as K, dir: next.desc ? 'desc' : 'asc' });
    },
  });
  const tableRows = table.getRowModel().rows;
  const visible = table.getVisibleLeafColumns();
  const fillAt = visible.findIndex((c) => byId.get(c.id)!.fill);
  const total = CHECK_WIDTH + ACTIONS_WIDTH + visible.reduce((n, c) => n + widthOf(byId.get(c.id)!), 0);
  const scrolls = columns.every((c) => c.yields === undefined);
  const setWidth = (columnId: string, width: number) => setLayout({ ...layout, sizes: { ...layout.sizes, [columnId]: Math.round(width) } });

  const headerMenu = (): MenuEntry[] => [
    { type: 'label', id: 'label', label: t('views.table.columns') },
    ...columns
      .filter((c) => !c.fill)
      .map((c): MenuEntry => {
        const on = !layout.hidden.includes(c.id);
        return {
          type: 'item',
          id: c.id,
          checked: on,
          label: out.has(c.id) ? t('views.table.noRoom', { column: c.header }) : c.header,
          onSelect: () => setLayout({ ...layout, hidden: on ? [...layout.hidden, c.id] : layout.hidden.filter((x) => x !== c.id) }),
        };
      }),
    { type: 'separator', id: 'separator' },
    { type: 'item', id: 'reset', label: t('views.table.reset'), onSelect: () => setLayout(DEFAULT_LAYOUT) },
  ];

  const onRowClick = (event: React.MouseEvent, at: number) => {
    const row = tableRows[at]!;
    if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
    if (master && (event.metaKey || event.ctrlKey)) {
      anchor.current = row.id;
      return row.toggleSelected();
    }
    if (master && event.shiftKey) {
      const from = Math.max(0, tableRows.findIndex((r) => r.id === (anchor.current ?? currentId)));
      return onSelectionChange(new Set([...selection, ...tableRows.slice(Math.min(from, at), Math.max(from, at) + 1).map((r) => r.id)]));
    }
    anchor.current = row.id;
    onOpen?.(row.original);
  };
  const onRowKey = (event: React.KeyboardEvent<HTMLTableRowElement>, at: number) => {
    if (event.target !== event.currentTarget) return;
    const row = tableRows[at]!;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const to = at + (event.key === 'ArrowDown' ? 1 : -1);
      const next = tableRows[to];
      if (next) {
        event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('tr[data-row]')[to]?.focus();
        if (currentId) onOpen?.(next.original);
      }
    } else if (event.key === 'Enter') onOpen?.(row.original);
    else if (event.key === ' ') row.toggleSelected();
    else return;
    event.preventDefault();
  };
  /** The one row Tab reaches; the arrows walk the rest. */
  const focusable = tableRows.find((r) => r.id === currentId)?.id ?? tableRows[0]?.id;

  return (
    <div ref={box}>
      <table aria-label={ariaLabel} style={{ minWidth: scrolls ? total : undefined }} className="w-full table-fixed border-separate border-spacing-0 text-[13px]">
        <colgroup>
          <col style={{ width: CHECK_WIDTH }} />
          {visible.map((c) => (
            <col key={c.id} style={byId.get(c.id)!.fill ? undefined : { width: widthOf(byId.get(c.id)!) }} />
          ))}
          <col style={{ width: ACTIONS_WIDTH }} />
        </colgroup>
        <RowContextMenu entries={headerMenu}>
          <thead className="sticky top-0 z-10 bg-background text-left text-[12px] text-muted-foreground">
            <tr>
              <th scope="col" className={cn(cellBase, 'border-border pr-0 pl-4')}>
                <Checkbox
                  aria-label={t('views.selectAll')}
                  disabled={tableRows.length === 0}
                  checked={table.getIsAllRowsSelected() ? true : tableRows.some((r) => r.getIsSelected()) ? 'indeterminate' : false}
                  onCheckedChange={(v) => table.toggleAllRowsSelected(v === true)}
                />
              </th>
              {visible.map((column, i) => {
                const c = byId.get(column.id)!;
                const sorted = sort && column.getIsSorted();
                const Arrow = sorted === 'desc' ? ArrowDownIcon : ArrowUpIcon;
                const right = c.align === 'right';
                // The fill column absorbs the change: columns before it grow from their right edge, columns after it from their left.
                const before = i < fillAt;
                const width = widthOf(c);
                const max = scrolls ? MAX_WIDTH : Math.min(MAX_WIDTH, width + Math.max(0, room - total));
                return (
                  <th
                    key={c.id}
                    scope="col"
                    aria-label={c.filtered ? t('views.table.filtered', { column: c.header }) : c.header}
                    aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cn(cellBase, 'relative border-border font-normal', right && 'text-right')}
                  >
                    <span className={cn('flex min-w-0 items-center gap-1', right && 'flex-row-reverse')}>
                      {sort && column.getCanSort() ? (
                        <button type="button" onClick={() => column.toggleSorting()} className={cn('flex h-7 min-w-0 items-center gap-1 outline-none hover:text-foreground focus-visible:underline', right && 'flex-row-reverse', sorted && 'text-foreground')}>
                          <span className="truncate">{c.header}</span>
                          {sorted && <Arrow aria-hidden strokeWidth={1.5} className="size-3 shrink-0" />}
                        </button>
                      ) : (
                        <span className="truncate">{c.header}</span>
                      )}
                      {c.filtered && <ListFilterIcon aria-hidden strokeWidth={2} className="size-3.5 shrink-0 text-primary" />}
                    </span>
                    {!c.fill && (
                      <Resizer
                        orientation="vertical"
                        label={t('views.table.width', { column: c.header })}
                        sign={before ? 1 : -1}
                        value={width}
                        min={c.minSize ?? 48}
                        max={max}
                        defaultValue={c.size}
                        onChange={(next) => setWidth(c.id, Math.min(max, Math.max(c.minSize ?? 48, next)))}
                        className={cn('absolute inset-y-2', before ? 'right-0' : 'left-0')}
                      />
                    )}
                  </th>
                );
              })}
              <th scope="col" className={cn(cellBase, 'border-border')}>
                <span className="sr-only">{t('views.rowActions', { name: '' })}</span>
              </th>
            </tr>
          </thead>
        </RowContextMenu>
        <tbody>
          {loading && <SkeletonTableRows columns={visible.map((c) => ({ align: byId.get(c.id)!.align }))} selectable actions cellClass={cellBase} />}
          {!loading && rows.length === 0 && empty && <EmptyRows empty={empty} span={visible.length + 2} />}
          {!loading &&
            tableRows.map((row, at) => {
              const selected = row.getIsSelected();
              const here = master && row.id === currentId;
              return (
                <RowContextMenu key={row.id} entries={() => rowMenu(row.original)}>
                  <tr
                    data-row
                    aria-selected={selected}
                    aria-current={here || undefined}
                    tabIndex={master ? (row.id === focusable ? 0 : -1) : undefined}
                    onClick={(e) => onRowClick(e, at)}
                    onKeyDown={master ? (e) => onRowKey(e, at) : undefined}
                    className={cn(
                      'group outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                      onOpen && 'cursor-default',
                      master && 'select-none',
                      here ? 'bg-muted' : selected ? 'bg-primary/[0.06]' : 'hover:bg-surface data-[state=open]:bg-surface',
                    )}
                  >
                    <td className={cn(cellBase, 'relative pr-0 pl-4', here && 'before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary')}>
                      <Checkbox aria-label={t('views.selectRow', { name: getRowLabel(row.original) })} checked={selected} onCheckedChange={(v) => row.toggleSelected(v === true)} />
                    </td>
                    {row.getVisibleCells().map((cell) => {
                      const c = byId.get(cell.column.id)!;
                      return (
                        <td key={cell.id} className={cn(cellBase, 'truncate', c.align === 'right' && 'text-right')}>
                          {c.cell(row.original)}
                        </td>
                      );
                    })}
                    <td className={cn(cellBase, 'px-1 text-center')}>
                      <span className="inline-flex align-middle opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">{rowActions(row.original)}</span>
                    </td>
                  </tr>
                </RowContextMenu>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}

function EmptyRows({ empty, span }: { empty: DataTableEmpty; span: number }) {
  if (empty.ghost === false) {
    return (
      <tr>
        <td colSpan={span} className="px-4 py-6 text-muted-foreground">
          <span className="flex items-baseline gap-3">
            {empty.title}
            {empty.actions}
          </span>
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
