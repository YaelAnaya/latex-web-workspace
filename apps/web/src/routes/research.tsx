import { Link, Navigate } from '@tanstack/react-router';
import { FolderClosedIcon, TelescopeIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { Button } from '@/components/ui/button';
import { useFilteredProjects } from '@/features/projects/api';
import { useResearchSummary } from '@/features/research/findings-api';
import { readLastProject } from '@/features/research/last-project';
import { ViewHeader } from '@/features/shell/ViewHeader';

/** /research has no list of its own: it leads to the project used last, or to the one with most to review. */
export function ResearchPage() {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active');
  const summary = useResearchSummary();
  const active = projects.data;
  if (active && active.length > 0 && summary.isFetched) {
    const last = readLastProject();
    const totals = [...(summary.data ?? [])].sort((a, b) => b.pending - a.pending || b.findings - a.findings).filter((x) => active.some((p) => p.id === x.projectId));
    const projectId = active.find((p) => p.id === last)?.id ?? totals[0]?.projectId ?? active[0]!.id;
    return <Navigate to="/projects/$projectId/research" params={{ projectId }} replace />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ViewHeader icon={TelescopeIcon} title={t('research.title')} />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none">
        {projects.isError && !active ? (
          <InlineError title={t('states.loadFailedTitle')} error={projects.error} onRetry={() => void projects.refetch()} retrying={projects.isFetching} />
        ) : active?.length === 0 ? (
          <EmptyState
            illustration="projects"
            title={t('research.home.empty')}
            description={t('research.home.emptyDescription')}
            actions={
              <Button size="sm" variant="outline" asChild>
                <Link to="/projects">
                  <FolderClosedIcon data-icon="inline-start" />
                  {t('views.goToProjects')}
                </Link>
              </Button>
            }
          />
        ) : (
          <PanelSkeleton variant="lines" label={t('common.loading')} />
        )}
      </main>
    </div>
  );
}
