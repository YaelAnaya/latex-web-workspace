import { CircleDotIcon, CircleXIcon, RefreshCwIcon, TriangleAlertIcon, WifiOffIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { countProblems } from '@/features/build/lib/problems';
import { useProblems } from '@/features/build/use-problems';
import { useActiveDocument, useEditorSessionInstance, useEditorTabs } from '@/features/editor/editor-context';
import { countWords } from '@/features/editor/lib/word-count';
import { GitStatusSummary } from '@/features/git/components/GitStatusSummary';
import { NotificationsSegment, ServerSegment, VersionLabel } from '@/features/shell/status/StatusSegments';
import { cn } from '@/lib/utils';
import { CONNECTION, useConnectionStore } from '@/stores/connection-store';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { useSelectionStore } from '@/stores/selection-store';
import { TEXLAB, type TexlabStatus } from '../status';

export interface StatusBarProps {
  projectId: string;
  texlab: TexlabStatus;
  /** Retry action shown while LaTeX assistance is unavailable. */
  onTexlabRetry?: () => void;
  dirtyPaths: readonly string[];
  notice: string | null;
}

const STROKE = 1.5;

/**
 * Word-like status bar: words · problems (opens the Problems tab) · Git · TexLab · connection on the
 * left; position and encoding, then the app segments (server, notifications, version → activity
 * stack) on the right. Build status, engine and layout live in the top bar.
 */
export function StatusBar({ projectId, texlab, onTexlabRetry, dirtyPaths, notice }: StatusBarProps) {
  const { t, i18n } = useTranslation();
  const cursor = useSelectionStore((s) => s.cursor);
  const connection = useConnectionStore((s) => s.status);
  const showPanelTab = useLayoutStore((s) => s.showPanelTab);
  const { tabs, activePath } = useEditorTabs();
  const active = tabs.find((tab) => tab.path === activePath);
  const session = useEditorSessionInstance();
  const doc = useActiveDocument();
  const problems = useProblems(projectId, dirtyPaths);
  const counts = countProblems(problems.problems);
  const isTex = !!doc && /\.(tex|ltx|sty|cls)$/i.test(doc.path);
  // Recounted per buffer version (useActiveDocument re-renders on every edit; counting is linear).
  const words = useMemo(() => (doc && isTex ? countWords(session.getText(doc.path) ?? '') : null), [doc, isTex, session]);
  const nf = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);

  return (
    <footer aria-label={t('workspace.status.label')} className="flex h-7 shrink-0 items-stretch border-t border-border bg-surface text-[12px] text-muted-foreground">
      {words !== null && (
        <Item className="pl-3" title={t('workspace.status.wordsHint')}>
          <span className="tabular-nums">{t('workspace.status.words', { count: words, formatted: nf.format(words) })}</span>
        </Item>
      )}
      <button
        type="button"
        onClick={() => showPanelTab(PANEL_TABS.PROBLEMS)}
        className="flex items-center gap-2 px-2 tabular-nums outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="inline-flex items-center gap-1">
          <CircleXIcon aria-hidden strokeWidth={STROKE} className={cn('size-3.5', counts.error > 0 && 'text-error')} />
          {/* The name is the visible counts plus sr-only words (axe: label-content-name-mismatch). */}
          <span className="sr-only">{t('build.problems.errors')}:</span>
          {counts.error}
        </span>
        <span className="inline-flex items-center gap-1">
          <TriangleAlertIcon aria-hidden strokeWidth={STROKE} className={cn('size-3.5', counts.warning > 0 && 'text-warning')} />
          <span className="sr-only">{t('build.problems.warnings')}:</span>
          {counts.warning}
        </span>
      </button>
      <Item>
        <GitStatusSummary projectId={projectId} />
      </Item>
      <Item>
        <CircleDotIcon aria-hidden className={texlab === TEXLAB.READY ? 'size-3 text-success' : texlab === TEXLAB.UNAVAILABLE ? 'size-3 text-warning' : 'size-3'} />
        <span role="status">{t(`workspace.status.texlab.${texlab}`)}</span>
        {texlab === TEXLAB.UNAVAILABLE && onTexlabRetry && (
          <button type="button" onClick={onTexlabRetry} className="ml-1 px-1 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
            {t('workspace.status.texlab.retry')}
          </button>
        )}
      </Item>
      {connection !== CONNECTION.ONLINE && (
        <Item>
          {connection === CONNECTION.OFFLINE ? <WifiOffIcon aria-hidden className="size-3.5 text-warning" /> : <RefreshCwIcon aria-hidden className="size-3.5" />}
          <span role="status">{t(`workspace.status.connection.${connection}`)}</span>
        </Item>
      )}
      <span role="status" aria-live="polite" className="ml-2 flex min-w-0 items-center truncate text-foreground">
        {notice}
      </span>
      <div className="ml-auto flex items-stretch pr-1">
        {active && cursor && <Item className="tabular-nums">{t('workspace.status.position', { line: cursor.line, col: cursor.col })}</Item>}
        {active && (
          <Item>
            {active.bom ? t('workspace.status.encodingBom') : t('workspace.status.encoding')} · {active.eol}
          </Item>
        )}
        <span aria-hidden className="mx-1 my-1.5 w-px bg-border" />
        <ServerSegment />
        <NotificationsSegment />
        <VersionLabel className="pr-2" />
      </div>
    </footer>
  );
}

function Item({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn('flex items-center gap-1 px-2', className)}>
      {children}
    </span>
  );
}
