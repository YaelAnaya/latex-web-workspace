import { AlertTriangleIcon, PlayIcon, XIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/app/states/EmptyState';
import { StaleChip } from '@/components/app/states/StaleNotice';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { BUILD_PHASES, PDF_FRESHNESS } from '@/features/build/lib/build-state';
import type { BuildController } from '@/features/build/use-build-controller';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { useDelayedFlag } from '@/lib/use-delayed-flag';
import { cn } from '@/lib/utils';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { artifactPdfUrl } from '../api';
import { SYNC_ACTIONS, SYNC_ISSUE_ACTION } from '../lib/sync';
import type { SyncController } from '../use-sync-controller';
import { PdfViewer, type PdfViewerHandle } from './PdfViewer';

export interface PdfPaneProps {
  projectId: string;
  build: BuildController;
  sync: SyncController;
  viewerRef: React.RefObject<PdfViewerHandle | null>;
}

/**
 * PDF pane wired to `GET P/artifacts/latest` (refetched on `artifact.ready`):
 * last valid PDF, stale badge, build-failed and SyncTeX notices, empty state
 * with a Build action (APP_FLOW §4, UX brief §6).
 */
export function PdfPane({ projectId, build, sync, viewerRef }: PdfPaneProps) {
  const { t } = useTranslation();
  const latest = build.latest;
  const artifact = latest?.artifact ?? null;
  const status = build.status;
  const failed = status.phase === BUILD_PHASES.FAILED || status.phase === BUILD_PHASES.INTERRUPTED;
  // A failed build keeps the last valid PDF: the build toast (top-bar controller) announces it and
  // this toolbar chip marks the PDF as old and opens Problems.
  const failing = failed && artifact !== null;
  const viewProblems = () => useLayoutStore.getState().showPanelTab(PANEL_TABS.PROBLEMS);

  const issue = sync.issue;
  const issueAction = issue ? SYNC_ISSUE_ACTION[issue.issue] : null;
  const runIssueAction = () => {
    sync.dismissIssue();
    if (issueAction === SYNC_ACTIONS.SAVE_AND_BUILD) void build.saveAllAndBuild();
    else if (issueAction === SYNC_ACTIONS.BUILD) build.requestBuild();
    else if (issueAction === SYNC_ACTIONS.RETRY) sync.retry();
  };

  const banner = (
    <>
      {issue && (
        <PaneNotice tone="warning" icon={<AlertTriangleIcon aria-hidden className="size-4 shrink-0" />} onDismiss={sync.dismissIssue}>
          {t(`build.sync.${issue.issue}`)}
          {issueAction && (
            <Button size="xs" variant="outline" onClick={runIssueAction}>
              {t(`build.sync.actions.${issueAction}`)}
            </Button>
          )}
        </PaneNotice>
      )}
    </>
  );

  const empty = build.latestLoading ? (
    <DeferredStatus label={t('workspace.pdf.loading')} />
  ) : status.busy ? (
    <DeferredStatus label={t('build.pdf.building')} />
  ) : failed ? (
    <EmptyState
      illustration="pdf"
      title={t('build.phase.failed')}
      description={t('build.pdf.failedNoPdf')}
      actions={
        <>
          <Button size="sm" variant="outline" onClick={viewProblems}>
            {t('build.pdf.viewProblems')}
          </Button>
          <Button size="sm" onClick={build.requestBuild} disabled={build.starting}>
            <PlayIcon data-icon="inline-start" />
            {t('build.toolbar.build')}
          </Button>
        </>
      }
    />
  ) : (
    <EmptyState
      illustration="pdf"
      title={t('workspace.pdf.empty')}
      description={t('workspace.pdf.emptyDescription')}
      actions={
        <>
          <Button size="sm" onClick={build.requestBuild} disabled={build.starting}>
            <PlayIcon data-icon="inline-start" />
            {t('build.toolbar.build')}
          </Button>
          <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            {t('states.orPress')} <Kbd>{SHORTCUT_LABELS.build()}</Kbd>
          </span>
        </>
      }
    />
  );

  return (
    <PdfViewer
      ref={viewerRef}
      source={artifact ? { key: artifact.id, url: artifactPdfUrl(projectId, artifact.id) } : null}
      stale={status.freshness === PDF_FRESHNESS.STALE}
      downloadUrl={artifact ? artifactPdfUrl(projectId, artifact.id, true) : undefined}
      highlights={sync.highlights}
      highlightKey={sync.highlightKey}
      onInverseSync={artifact ? sync.inverseSync : undefined}
      onForwardSync={sync.forwardSync}
      onBuild={build.requestBuild}
      banner={banner}
      empty={empty}
      activity={
        <>
          {artifact && status.busy && <BuildingIndicator />}
          {failing && <StaleChip label={t('states.pdfFailedChip')} onClick={viewProblems} />}
        </>
      }
    />
  );
}

/** Notice under the PDF toolbar: icon, message, actions; wraps instead of truncating. */
function PaneNotice({
  tone,
  icon,
  onDismiss,
  children,
}: {
  tone: 'error' | 'warning';
  icon: React.ReactNode;
  onDismiss: () => void;
  children: [React.ReactNode, React.ReactNode];
}) {
  const { t } = useTranslation();
  const [message, action] = children;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'mx-2 mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border bg-card px-2.5 py-1.5 text-[13px]',
        tone === 'error' ? 'border-error/40 text-error' : 'border-warning text-foreground',
      )}
    >
      <span className={cn('flex min-w-0 flex-1 basis-56 items-start gap-2', tone === 'warning' && '[&>svg]:text-warning')}>
        {icon}
        <span className="min-w-0">{message}</span>
      </span>
      <span className="ml-auto flex items-center gap-1">
        {action}
        <Button size="icon-xs" variant="ghost" aria-label={t('build.pdf.dismiss')} onClick={onDismiss}>
          <XIcon />
        </Button>
      </span>
    </div>
  );
}

/** "Diferido": nothing for the first 300 ms, then a quiet line; never flashes for fast loads. */
function DeferredStatus({ label }: { label: string }) {
  const shown = useDelayedFlag(true, 300);
  return (
    <div role="status" aria-label={label} className="flex h-full items-center justify-center">
      {shown && (
        <span className="flex items-center gap-2 text-[13px] text-muted-foreground animate-in fade-in-0 duration-150">
          <Spinner className="size-3.5" />
          {label}
        </span>
      )}
    </div>
  );
}

/** Rebuild over an existing PDF: the old pages stay sharp; after 300 ms the toolbar shows progress. */
function BuildingIndicator() {
  const { t, i18n } = useTranslation();
  const shown = useDelayedFlag(true, 300);
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, []);
  if (!shown) return null;
  const seconds = ((now - start) / 1000).toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <span role="status" className="flex shrink-0 items-center gap-1.5 px-1 text-[12px] text-muted-foreground tabular-nums animate-in fade-in-0 duration-150">
      <Spinner aria-hidden className="size-3" />
      {t('states.building', { seconds })}
    </span>
  );
}
