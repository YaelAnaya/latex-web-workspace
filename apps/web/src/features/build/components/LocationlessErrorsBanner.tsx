import { CircleXIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { useBuildDiagnostics } from '../api';
import { describeExplanation, problemSourceLabel } from '../lib/describe-problem';
import { explain } from '../lib/explain';

/**
 * Thin banner above the editor for build errors that point at no file (BibTeX can't find the
 * database, a tool is missing…): they have no line to carry a gutter icon. Details stay in Problems.
 */
export function LocationlessErrorsBanner({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const { data } = useBuildDiagnostics(projectId);
  const showPanelTab = useLayoutStore((s) => s.showPanelTab);
  const errors = (data?.items ?? []).filter((d) => !d.path && d.severity === 'error');
  const first = errors[0];
  if (!first) return null;
  const found = explain(first.message, first.raw);
  const title = found ? describeExplanation(t, i18n.language, found).title : first.message;
  return (
    <Alert className="rounded-none border-x-0 border-t-0 py-1.5" role="status">
      <CircleXIcon aria-hidden className="text-error" />
      <AlertDescription className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 truncate text-foreground" title={first.message}>
          {t('workspace.diagnostics.locationless', { count: errors.length, title })}
        </span>
        <span className="shrink-0 text-[12px] text-muted-foreground">{problemSourceLabel('build', first.tool)}</span>
        <Button size="xs" variant="outline" onClick={() => showPanelTab(PANEL_TABS.PROBLEMS)}>
          {t('status.viewInProblems')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
