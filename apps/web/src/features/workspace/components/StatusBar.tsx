import { CircleDotIcon, WifiOffIcon, RefreshCwIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { TEXLAB, type TexlabStatus } from '../status';
import type { Engine } from '@/lib/api-contract';
import { CONNECTION, useConnectionStore } from '@/stores/connection-store';
import { useSelectionStore } from '@/stores/selection-store';
import { useEditorTabs } from '@/features/editor/editor-context';
import { GitStatusSummary } from '@/features/git/components/GitStatusSummary';

export interface StatusBarProps {
  projectId: string;
  engine: Engine;
  texlab: TexlabStatus;
  /** Retry action shown while LaTeX assistance is unavailable. */
  onTexlabRetry?: () => void;
  /** Build phase + PDF freshness (features/build BuildStatusSegment). */
  buildSegment: React.ReactNode;
  notice: string | null;
}

/** Git · TexLab · engine · Ln/Col · encoding · build freshness (UX brief §2). */
export function StatusBar({ projectId, engine, texlab, onTexlabRetry, buildSegment, notice }: StatusBarProps) {
  const { t } = useTranslation();
  const cursor = useSelectionStore((s) => s.cursor);
  const connection = useConnectionStore((s) => s.status);
  const { tabs, activePath } = useEditorTabs();
  const active = tabs.find((tab) => tab.path === activePath);

  return (
    <footer
      aria-label={t('workspace.status.label')}
      className="flex h-6 shrink-0 items-center gap-0 border-t border-border bg-surface px-2 text-[12px] text-muted-foreground"
    >
      <Item>
        <GitStatusSummary projectId={projectId} />
      </Item>
      <Item>
        <CircleDotIcon aria-hidden className={texlab === TEXLAB.READY ? 'size-3 text-success' : texlab === TEXLAB.UNAVAILABLE ? 'size-3 text-warning' : 'size-3'} />
        <span role="status">{t(`workspace.status.texlab.${texlab}`)}</span>
        {texlab === TEXLAB.UNAVAILABLE && onTexlabRetry && (
          <button type="button" onClick={onTexlabRetry} className="ml-1 rounded-sm px-1 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            {t('workspace.status.texlab.retry')}
          </button>
        )}
      </Item>
      <Item>{t(`workspace.status.engine.${engine}`)}</Item>
      {connection !== CONNECTION.ONLINE && (
        <Item>
          {connection === CONNECTION.OFFLINE ? <WifiOffIcon aria-hidden className="size-3.5 text-warning" /> : <RefreshCwIcon aria-hidden className="size-3.5" />}
          <span role="status">{t(`workspace.status.connection.${connection}`)}</span>
        </Item>
      )}
      <span role="status" aria-live="polite" className="ml-2 min-w-0 truncate text-foreground">
        {notice}
      </span>
      <div className="ml-auto flex items-center">
        {active && cursor && <Item className="tabular-nums">{t('workspace.status.position', { line: cursor.line, col: cursor.col })}</Item>}
        {active && (
          <Item>
            {active.bom ? t('workspace.status.encodingBom') : t('workspace.status.encoding')} · {active.eol}
          </Item>
        )}
        {buildSegment}
      </div>
    </footer>
  );
}

function Item({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn('flex h-full items-center gap-1 px-2 first:pl-0', className)}>{children}</span>;
}
