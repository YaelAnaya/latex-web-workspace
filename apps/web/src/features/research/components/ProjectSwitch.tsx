import { ChevronDownIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useFilteredProjects } from '@/features/projects/api';
import type { Project } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { useResearchSummary } from '../findings-api';
import { PendingCount } from './StatusMark';

/** The name of the project is the control that changes it. Projects with research come first. */
export function ProjectSwitch({ project, onChange }: { project: Pick<Project, 'id' | 'displayName'>; onChange: (projectId: string) => void }) {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active').data ?? [];
  const totals = new Map((useResearchSummary().data ?? []).map((x) => [x.projectId, x]));
  const used = projects.filter((p) => totals.has(p.id));
  const unused = projects.filter((p) => !totals.has(p.id));
  const item = (p: Project) => (
    <DropdownMenuItem key={p.id} aria-current={p.id === project.id || undefined} onSelect={() => onChange(p.id)} className={cn(p.id === project.id && 'font-medium')}>
      <span className="min-w-0 flex-1 truncate" title={p.displayName}>
        {p.displayName}
      </span>
      <PendingCount count={totals.get(p.id)?.pending ?? 0} />
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('research.switcher.label', { name: project.displayName })} className="-ml-1.5 flex h-7 max-w-[calc(100%+0.375rem)] min-w-0 items-center gap-1 px-1.5 outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[state=open]:bg-muted">
        <span className="truncate">{project.displayName}</span>
        <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-64 overflow-y-auto">
        {used.length > 0 && <DropdownMenuLabel>{t('research.switcher.with')}</DropdownMenuLabel>}
        {used.map(item)}
        {used.length > 0 && unused.length > 0 && <DropdownMenuSeparator />}
        {unused.length > 0 && <DropdownMenuLabel>{t(used.length > 0 ? 'research.switcher.without' : 'research.switcher.all')}</DropdownMenuLabel>}
        {unused.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
