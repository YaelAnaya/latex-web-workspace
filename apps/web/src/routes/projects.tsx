import { Link } from '@tanstack/react-router';
import { FileTextIcon, SettingsIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { ErrorState } from '@/components/app/QueryState';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjects } from '@/features/projects/api';
import { CreateProjectDialog } from '@/features/projects/components/CreateProjectDialog';
import { HealthIndicator } from '@/features/projects/components/HealthIndicator';
import { ProjectList } from '@/features/projects/components/ProjectList';
import { RegisterFolderDialog } from '@/features/projects/components/RegisterFolderDialog';

export function ProjectsPage() {
  const { t } = useTranslation();
  const projects = useProjects();

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-4">
        <span className="font-medium">{t('app.name')}</span>
        <div className="ml-auto">
          <IconButton label={t('workspace.toolbar.appSettings')} asChild>
            <Link to="/settings">
              <SettingsIcon />
            </Link>
          </IconButton>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-6 py-10">
        <div className="flex flex-wrap items-end gap-3">
          <div className="mr-auto flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{t('projects.title')}</h1>
            <HealthIndicator />
          </div>
          <RegisterFolderDialog />
          <CreateProjectDialog />
        </div>

        <section aria-labelledby="recent-heading" className="flex flex-col gap-2">
          <h2 id="recent-heading" className="text-[14px] font-medium">
            {t('projects.recent')}
          </h2>
          {projects.isPending ? (
            <div role="status" aria-label={t('common.loading')} className="flex flex-col gap-px overflow-hidden rounded-lg border border-border">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-[60px] rounded-none" />
              ))}
            </div>
          ) : projects.isError ? (
            <ErrorState title={t('projects.loadError')} error={projects.error} onRetry={() => void projects.refetch()} />
          ) : projects.data.length === 0 ? (
            <Empty className="border border-dashed border-border bg-background">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FileTextIcon />
                </EmptyMedia>
                <EmptyTitle>{t('projects.empty')}</EmptyTitle>
                <EmptyDescription>{t('projects.emptyDescription')}</EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="flex-row justify-center">
                <RegisterFolderDialog />
                <CreateProjectDialog />
              </EmptyContent>
            </Empty>
          ) : (
            <ProjectList projects={projects.data} />
          )}
        </section>
      </main>
    </div>
  );
}
