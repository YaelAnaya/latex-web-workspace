import { BookOpenIcon, BotMessageSquareIcon, FilesIcon, GitBranchIcon, ListTreeIcon, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ACTIVITIES, useLayoutStore, type Activity } from '@/stores/layout-store';

const ITEMS: { id: Activity; icon: LucideIcon; labelKey: `workspace.activity.${Activity}` }[] = [
  { id: ACTIVITIES.EXPLORER, icon: FilesIcon, labelKey: 'workspace.activity.explorer' },
  { id: ACTIVITIES.OUTLINE, icon: ListTreeIcon, labelKey: 'workspace.activity.outline' },
  { id: ACTIVITIES.BIBLIOGRAPHY, icon: BookOpenIcon, labelKey: 'workspace.activity.bibliography' },
  { id: ACTIVITIES.GIT, icon: GitBranchIcon, labelKey: 'workspace.activity.git' },
  { id: ACTIVITIES.PROPOSALS, icon: BotMessageSquareIcon, labelKey: 'workspace.activity.proposals' },
];

/** 44 px activity rail: icon + tooltip + accessible name; selection shown by indicator bar and pressed state. */
export function ActivityRail({
  sidebarOpen,
  onSelect,
  badges = {},
}: {
  sidebarOpen: boolean;
  onSelect: (activity: Activity) => void;
  /** Counts shown as a badge on an activity (e.g. pending agent proposals). */
  badges?: Partial<Record<Activity, number>>;
}) {
  const { t } = useTranslation();
  const activity = useLayoutStore((s) => s.activity);

  return (
    <nav aria-label={t('workspace.activity.label')} className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2">
      {ITEMS.map(({ id, icon: Icon, labelKey }) => {
        const selected = sidebarOpen && activity === id;
        const label = t(labelKey);
        const badge = badges[id] ?? 0;
        const accessibleName = badge > 0 ? `${label}, ${t('integrations.proposals.badge', { count: badge })}` : label;
        return (
          <Tooltip key={id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={accessibleName}
                aria-pressed={selected}
                aria-controls="workspace-sidebar"
                onClick={() => onSelect(id)}
                className={cn(
                  'relative grid size-9 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
                  selected && 'bg-muted text-foreground',
                )}
              >
                {selected && <span aria-hidden className="absolute top-1.5 bottom-1.5 -left-1 w-0.5 rounded-full bg-primary" />}
                <Icon aria-hidden className="size-[18px]" />
                {badge > 0 && (
                  <span
                    aria-hidden
                    data-testid={`activity-badge-${id}`}
                    className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums"
                  >
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{label}</TooltipContent>
          </Tooltip>
        );
      })}
    </nav>
  );
}
