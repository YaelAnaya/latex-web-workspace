import { FileTextIcon, FolderClosedIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTableFooterButton } from '@/components/app/DataTable';
import { ErrorState } from '@/components/app/QueryState';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useFilteredProjects } from '@/features/projects/api';
import { CreateProjectDialog } from '@/features/projects/components/CreateProjectDialog';
import { HealthIndicator } from '@/features/projects/components/HealthIndicator';
import { ConfirmUnregister, ProjectBulkActions, ProjectsTable } from '@/features/projects/components/ProjectViews';
import { useProjectTableState } from '@/features/projects/components/use-project-table';
import { RegisterFolderDialog } from '@/features/projects/components/RegisterFolderDialog';
import { FilterInput, SelectionBar, SortMenu, ViewHeader } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';

export function EmptyRows({ title, description }: { title: string; description?: string }) {
  return (
    <Empty className="border-0 p-0">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileTextIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  );
}

/** /projects: every active project (not archived, not in the trash) as a table. */
export function ProjectsPage() {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active');
  const table = useProjectTableState(projects.data, { key: 'lastOpened', dir: 'desc' });
  const [toDelete, setToDelete] = useState<Project[] | null>(null);
  const selected = table.rows.filter((p) => table.selection.has(p.id));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={FolderClosedIcon}
        title={t('views.projects.title')}
        titleAddon={
          <span className="ml-1 hidden text-[12px] text-muted-foreground lg:inline">
            <HealthIndicator />
          </span>
        }
        actions={
          <>
            <RegisterFolderDialog />
            <CreateProjectDialog />
          </>
        }
        toolbar={
          selected.length > 0 ? (
            <SelectionBar count={selected.length} onClear={() => table.setSelection(new Set())}>
              <ProjectBulkActions mode="active" selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />
            </SelectionBar>
          ) : (
            <>
              <FilterInput value={table.query} onChange={table.setQuery} />
              <SortMenu
                value={table.sort}
                onChange={table.setSort}
                options={[
                  { key: 'lastOpened', label: t('views.sortBy.lastOpened') },
                  { key: 'name', label: t('views.sortBy.name') },
                  { key: 'path', label: t('views.sortBy.path') },
                ]}
              />
              <span className="ml-auto px-2.5 text-[12px] text-muted-foreground tabular-nums">{t('views.count', { count: table.rows.length })}</span>
            </>
          )
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        {projects.isError ? (
          <ErrorState title={t('projects.loadError')} error={projects.error} onRetry={() => void projects.refetch()} className="m-6" />
        ) : (
          <ProjectsTable
            mode="active"
            rows={table.rows}
            loading={projects.isPending}
            selection={table.selection}
            onSelectionChange={table.setSelection}
            onDelete={setToDelete}
            empty={
              table.query ? (
                <EmptyRows title={t('views.projects.noMatch', { query: table.query })} />
              ) : (
                <EmptyRows title={t('views.projects.empty')} description={t('views.projects.emptyDescription')} />
              )
            }
            footer={<CreateProjectDialog trigger={<DataTableFooterButton icon={PlusIcon}>{t('projects.newProject')}</DataTableFooterButton>} />}
          />
        )}
      </main>
      <ConfirmUnregister projects={toDelete} onClose={() => setToDelete(null)} />
    </div>
  );
}
