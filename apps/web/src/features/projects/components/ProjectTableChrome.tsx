import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTableFooter } from '@/components/app/DataTable';
import { FilterInput, RefreshButton, SelectionBar, SortMenu, ViewTabs } from '@/features/shell/ViewHeader';
import type { ProjectSortKey, ProjectTab, useProjectTableState } from './use-project-table';

type TableState = ReturnType<typeof useProjectTableState>;

/**
 * Ledger toolbar for a project table: saved-view tabs, search, sort and refresh — or the bulk
 * actions while rows are selected.
 */
export function ProjectTableToolbar({
  table,
  tabs,
  sortOptions,
  onRefresh,
  refreshing,
  bulkActions,
}: {
  table: TableState;
  tabs: readonly ProjectTab[];
  sortOptions: readonly ProjectSortKey[];
  onRefresh: () => void;
  refreshing: boolean;
  bulkActions: ReactNode;
}) {
  const { t } = useTranslation();
  if (table.selection.size > 0) {
    return (
      <SelectionBar count={table.selection.size} onClear={() => table.setSelection(new Set())}>
        {bulkActions}
      </SelectionBar>
    );
  }
  return (
    <>
      <ViewTabs tabs={tabs.map((id) => ({ id, label: t(`views.tabs.${id}`), count: table.counts[id] }))} value={table.tab} onChange={(id) => table.setTab(id as ProjectTab)} />
      <FilterInput value={table.query} onChange={table.setQuery} />
      <SortMenu value={table.sort} onChange={table.setSort} options={sortOptions.map((key) => ({ key, label: t(`views.sortBy.${key}`) }))} />
      <RefreshButton onRefresh={onRefresh} pending={refreshing} />
    </>
  );
}

export function ProjectTableFooter({ table }: { table: TableState }) {
  return <DataTableFooter selected={table.selection.size} total={table.rows.length} pagination={table.pagination} />;
}
