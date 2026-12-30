import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useEffect } from 'react';
import { projectQueryOptions } from '@/features/projects/api';
import { ResearchWorkspace } from '@/features/research/components/ResearchWorkspace';
import { writeLastProject } from '@/features/research/last-project';

const route = getRouteApi('/app/shell/projects/$projectId/research');

/** /projects/:id/research: the view and what is open are in the address. */
export function ProjectResearchPage() {
  const { projectId } = route.useParams();
  const { view = 'articles', open } = route.useSearch();
  const navigate = route.useNavigate();
  const { data: project } = useSuspenseQuery(projectQueryOptions(projectId));
  useEffect(() => writeLastProject(projectId), [projectId]);
  return (
    <ResearchWorkspace
      key={projectId}
      project={project}
      onProject={(id) => void navigate({ to: '/projects/$projectId/research', params: { projectId: id }, search: { ...(view !== 'articles' && { view }) } })}
      view={view}
      onView={(next) => void navigate({ search: { ...(next !== 'articles' && { view: next }) }, replace: true })}
      open={open}
      onOpen={(id) => void navigate({ search: (prev) => ({ ...(prev.view && { view: prev.view }), ...(id && { open: id }) }), replace: true })}
    />
  );
}
