import { FolderClosedIcon, FolderOpenIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useFilteredProjects } from '@/features/projects/api';
import { CreateProjectDialog } from '@/features/projects/components/CreateProjectDialog';
import { HealthIndicator } from '@/features/projects/components/HealthIndicator';
import { ProjectTableFooter, ProjectTableToolbar } from '@/features/projects/components/ProjectTableChrome';
import { ConfirmUnregister, ProjectBulkActions, ProjectsTable } from '@/features/projects/components/ProjectViews';
import { useEmptyCopy, useProjectTableState, type ProjectTab } from '@/features/projects/components/use-project-table';
import { RegisterFolderDialog } from '@/features/projects/components/RegisterFolderDialog';
import { QueryNoticeChip, QueryNoticeToast } from '@/features/shell/QueryNotice';
import { useQueryNotice } from '@/features/shell/use-query-notice';
import { ViewHeader } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';

const TABS: readonly ProjectTab[] = ['all', 'recent', 'unfiled'];

/** /projects: every active project (not archived, not in the trash) as a table. */
export function ProjectsPage() {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active');
  const table = useProjectTableState(projects.data, { key: 'lastOpened', dir: 'desc' }, TABS);
  const [toDelete, setToDelete] = useState<Project[] | null>(null);
  const selected = table.rows.filter((p) => table.selection.has(p.id));
  const notice = useQueryNotice(projects);
  const emptyCopy = useEmptyCopy(table.total, table.query, {
    illustration: 'projects',
    title: t('views.projects.empty'),
    description: t('views.projects.emptyDescription'),
    actions: (
      <>
        <CreateProjectDialog
          trigger={
            <Button size="sm">
              <PlusIcon data-icon="inline-start" />
              {t('views.projects.createFirst')}
            </Button>
          }
        />
        <RegisterFolderDialog
          trigger={
            <Button size="sm" variant="outline">
              <FolderOpenIcon data-icon="inline-start" />
              {t('views.projects.registerExisting')}
            </Button>
          }
        />
      </>
    ),
  });

  const empty = notice.failing && !notice.hasData ? { title: t('states.loadFailedTitle'), ghost: false } : emptyCopy;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={FolderClosedIcon}
        title={t('views.projects.title')}
        titleAddon={
          <>
            <span className="ml-1 hidden text-[12px] text-muted-foreground lg:inline">
              <HealthIndicator />
            </span>
            <QueryNoticeChip notice={notice} />
          </>
        }
        actions={
          <>
            <RegisterFolderDialog />
            <CreateProjectDialog />
          </>
        }
        selecting={selected.length > 0}
        toolbar={
          <ProjectTableToolbar
            table={table}
            tabs={TABS}
            sortOptions={['lastOpened', 'name', 'path']}
            onRefresh={() => void projects.refetch()}
            refreshing={projects.isFetching}
            bulkActions={<ProjectBulkActions mode="active" selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />}
          />
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        <ProjectsTable mode="active" rows={table.pageRows} loading={projects.isPending && !projects.isError} selection={table.selection} onSelectionChange={table.setSelection} onDelete={setToDelete} empty={empty} />
      </main>
      <ProjectTableFooter table={table} />
      <QueryNoticeToast notice={notice} className="right-4 bottom-14" />
      <ConfirmUnregister projects={toDelete} onClose={() => setToDelete(null)} />
    </div>
  );
}
