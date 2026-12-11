import { Link } from '@tanstack/react-router';
import { FolderIcon, ShieldAlertIcon, ShieldCheckIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import type { Project } from '@/lib/api-contract';
import { formatDateTime, formatRelativeTime } from '@/lib/format';

export function ProjectList({ projects }: { projects: readonly Project[] }) {
  const { t, i18n } = useTranslation();
  return (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
      {projects.map((project) => {
        const when = project.lastOpenedAt ?? null;
        return (
          <li key={project.id}>
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              className="flex items-center gap-3 px-4 py-3 outline-none hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{project.displayName}</span>
                <span className="truncate font-mono text-[12px] text-muted-foreground" title={project.rootRelativePath}>
                  {project.rootRelativePath}
                </span>
              </div>
              {project.trusted ? (
                <Badge variant="outline" className="gap-1 text-success">
                  <ShieldCheckIcon aria-hidden />
                  {t('projects.trusted')}
                </Badge>
              ) : (
                <Badge variant="outline" className="gap-1 text-warning" title={t('projects.untrustedHint')}>
                  <ShieldAlertIcon aria-hidden />
                  {t('projects.untrusted')}
                </Badge>
              )}
              <time
                dateTime={when ?? undefined}
                title={when ? formatDateTime(when, i18n.language) : undefined}
                className="w-32 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums"
              >
                {t('projects.lastOpened', { when: when ? formatRelativeTime(when, i18n.language) : t('projects.never') })}
              </time>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
