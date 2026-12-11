import { ChevronDownIcon, LinkIcon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SHORTCUT_LABELS } from '@/features/workspace/shortcuts';
import type { Build } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { PANEL_TABS, useLayoutStore, type PanelTab } from '@/stores/layout-store';
import { useSelectionStore } from '@/stores/selection-store';
import { countProblems } from '../lib/problems';
import { useProblems } from '../use-problems';
import { BuildLogPanel } from './BuildLogPanel';
import { ProblemsPanel } from './ProblemsPanel';

export interface BottomPanelProps {
  projectId: string;
  /** Build shown in the Build log tab (the active one, else the latest). */
  build: Build | null;
  dirtyPaths: readonly string[];
  notify: (message: string) => void;
  /** References tab content (LSP references); an empty state when omitted. */
  references?: React.ReactNode;
}

/** Problems | Build log | References (UX brief §2). */
export function BottomPanel({ projectId, build, dirtyPaths, notify, references }: BottomPanelProps) {
  const { t } = useTranslation();
  const panelTab = useLayoutStore((s) => s.panelTab);
  const showPanelTab = useLayoutStore((s) => s.showPanelTab);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const activePath = useSelectionStore((s) => s.activePath);
  const problems = useProblems(projectId, dirtyPaths);
  const counts = countProblems(problems.problems);
  const badge = counts.error + counts.warning;

  return (
    <Tabs
      value={panelTab}
      onValueChange={(v) => showPanelTab(v as PanelTab)}
      // A named region (like the PDF <section>): aria-label is prohibited on a role-less <div>, so
      // assistive tech ignored the name. (Also sidesteps a Firefox-on-Linux content-process crash in
      // axe's aria-prohibited-attr check, which walks the subtree text of such elements.)
      role="region"
      aria-label={t('workspace.panel.label')}
      className="flex h-full min-h-0 flex-col gap-0 bg-background"
    >
      <div className="flex h-8 shrink-0 items-center border-b border-border px-1">
        <TabsList variant="line" className="h-8">
          <TabsTrigger value={PANEL_TABS.PROBLEMS} className="text-[12px]">
            {t('workspace.panel.problems')}
            <Badge
              variant={counts.error > 0 ? 'destructive' : 'secondary'}
              className={cn('h-4 min-w-4 px-1 text-[11px] tabular-nums')}
              aria-label={`${t('build.problems.errors')}: ${counts.error}, ${t('build.problems.warnings')}: ${counts.warning}`}
            >
              {badge}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value={PANEL_TABS.BUILD_LOG} className="text-[12px]">
            {t('workspace.panel.buildLog')}
          </TabsTrigger>
          <TabsTrigger value={PANEL_TABS.REFERENCES} className="text-[12px]">
            {t('workspace.panel.references')}
          </TabsTrigger>
        </TabsList>
        <div className="ml-auto flex items-center">
          <IconButton label={t('workspace.panel.collapse')} size="icon-xs" shortcut={SHORTCUT_LABELS.togglePanel()} onClick={togglePanel}>
            <ChevronDownIcon />
          </IconButton>
          <IconButton label={t('workspace.panel.close')} size="icon-xs" onClick={togglePanel}>
            <XIcon />
          </IconButton>
        </div>
      </div>
      <TabsContent value={PANEL_TABS.PROBLEMS} className="min-h-0 flex-1">
        <ProblemsPanel state={problems} activePath={activePath} notify={notify} />
      </TabsContent>
      <TabsContent value={PANEL_TABS.BUILD_LOG} className="min-h-0 flex-1">
        <BuildLogPanel projectId={projectId} build={build} notify={notify} />
      </TabsContent>
      <TabsContent value={PANEL_TABS.REFERENCES} className="min-h-0 flex-1 overflow-auto">
        {references ?? (
          <p className="flex items-center gap-2 px-3 py-2 text-[13px] text-muted-foreground">
            <LinkIcon aria-hidden className="size-4" />
            {t('workspace.panel.noReferences')}
          </p>
        )}
      </TabsContent>
    </Tabs>
  );
}
