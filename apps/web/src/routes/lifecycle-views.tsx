import { ArchiveIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/app/QueryState';
import { Button } from '@/components/ui/button';
import { useFilteredProjects } from '@/features/projects/api';
import { ConfirmUnregister, ProjectBulkActions, ProjectsTable } from '@/features/projects/components/ProjectViews';
import { useProjectTableState, type ProjectSortKey } from '@/features/projects/components/use-project-table';
import { FilterInput, SelectionBar, SortMenu, ViewHeader } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';
import { EmptyRows } from './projects';

function LifecycleView({ mode }: { mode: 'archived' | 'trashed' }) {
  const { t } = useTranslation();
  const projects = useFilteredProjects(mode);
  const dateKey: ProjectSortKey = mode === 'archived' ? 'archivedAt' : 'trashedAt';
  const table = useProjectTableState(projects.data, { key: dateKey, dir: 'desc' });
  const [toDelete, setToDelete] = useState<Project[] | null>(null);
  const selected = table.rows.filter((p) => table.selection.has(p.id));
  const copy = mode === 'archived' ? 'views.archive' : 'views.trash';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={mode === 'archived' ? ArchiveIcon : Trash2Icon}
        title={t(`${copy}.title`)}
        actions={
          mode === 'trashed' && (projects.data?.length ?? 0) > 0 ? (
            <Button variant="outline" onClick={() => setToDelete(projects.data ?? [])}>
              <Trash2Icon data-icon="inline-start" />
              {t('views.trash.emptyTrash')}
            </Button>
          ) : null
        }
        toolbar={
          selected.length > 0 ? (
            <SelectionBar count={selected.length} onClear={() => table.setSelection(new Set())}>
              <ProjectBulkActions mode={mode} selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />
            </SelectionBar>
          ) : (
            <>
              <FilterInput value={table.query} onChange={table.setQuery} />
              <SortMenu
                value={table.sort}
                onChange={table.setSort}
                options={[
                  { key: dateKey, label: t(`views.sortBy.${dateKey}`) },
                  { key: 'name', label: t('views.sortBy.name') },
                  { key: 'lastOpened', label: t('views.sortBy.lastOpened') },
                ]}
              />
              <span className="ml-auto truncate px-2.5 text-[12px] text-muted-foreground">{t(`${copy}.description`)}</span>
            </>
          )
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        {projects.isError ? (
          <ErrorState title={t('projects.loadError')} error={projects.error} onRetry={() => void projects.refetch()} className="m-6" />
        ) : (
          <ProjectsTable
            mode={mode}
            rows={table.rows}
            loading={projects.isPending}
            selection={table.selection}
            onSelectionChange={table.setSelection}
            onDelete={setToDelete}
            empty={table.query ? <EmptyRows title={t('views.projects.noMatch', { query: table.query })} /> : <EmptyRows title={t(`${copy}.empty`)} />}
          />
        )}
      </main>
      <ConfirmUnregister
        projects={toDelete}
        onClose={() => {
          setToDelete(null);
          table.setSelection(new Set());
        }}
      />
    </div>
  );
}

export const ArchivePage = () => <LifecycleView mode="archived" />;
export const TrashPage = () => <LifecycleView mode="trashed" />;
