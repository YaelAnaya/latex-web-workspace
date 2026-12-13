import { ArchiveIcon, FolderClosedIcon, Trash2Icon } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/app/QueryState';
import { Button } from '@/components/ui/button';
import { useFilteredProjects } from '@/features/projects/api';
import { ProjectTableFooter, ProjectTableToolbar } from '@/features/projects/components/ProjectTableChrome';
import { ConfirmUnregister, ProjectBulkActions, ProjectsTable } from '@/features/projects/components/ProjectViews';
import { useEmptyCopy, useProjectTableState, type ProjectSortKey } from '@/features/projects/components/use-project-table';
import { ViewHeader } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';

function LifecycleView({ mode }: { mode: 'archived' | 'trashed' }) {
  const { t } = useTranslation();
  const projects = useFilteredProjects(mode);
  const dateKey: ProjectSortKey = mode === 'archived' ? 'archivedAt' : 'trashedAt';
  const table = useProjectTableState(projects.data, { key: dateKey, dir: 'desc' });
  const [toDelete, setToDelete] = useState<Project[] | null>(null);
  const selected = table.rows.filter((p) => table.selection.has(p.id));
  const copy = mode === 'archived' ? 'views.archive' : 'views.trash';
  const empty = useEmptyCopy(table.total, table.query, {
    title: t(`${copy}.empty`),
    description: t(`${copy}.emptyDescription`),
    actions: (
      <Button size="sm" variant="outline" asChild>
        <Link to="/projects">
          <FolderClosedIcon data-icon="inline-start" />
          {t('views.goToProjects')}
        </Link>
      </Button>
    ),
  });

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
        selecting={selected.length > 0}
        toolbar={
          <ProjectTableToolbar
            table={table}
            tabs={['all']}
            sortOptions={[dateKey, 'name', 'lastOpened']}
            onRefresh={() => void projects.refetch()}
            refreshing={projects.isFetching}
            bulkActions={<ProjectBulkActions mode={mode} selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />}
          />
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        {projects.isError ? (
          <ErrorState title={t('projects.loadError')} error={projects.error} onRetry={() => void projects.refetch()} className="m-6" />
        ) : (
          <ProjectsTable mode={mode} rows={table.pageRows} loading={projects.isPending} selection={table.selection} onSelectionChange={table.setSelection} onDelete={setToDelete} empty={empty} />
        )}
      </main>
      <ProjectTableFooter table={table} />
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
