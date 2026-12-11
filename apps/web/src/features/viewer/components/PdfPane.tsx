import { AlertTriangleIcon, CircleAlertIcon, FileIcon, PlayIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { BUILD_PHASES, PDF_FRESHNESS } from '@/features/build/lib/build-state';
import type { BuildController } from '@/features/build/use-build-controller';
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
  const [dismissedFailure, setDismissedFailure] = useState<string | null>(null);
  const showFailure = failed && artifact !== null && build.build !== null && dismissedFailure !== build.build.id;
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
      {showFailure && (
        <PaneNotice tone="error" icon={<CircleAlertIcon aria-hidden className="size-4 shrink-0" />} onDismiss={() => setDismissedFailure(build.build?.id ?? null)}>
          {t('build.pdf.failedKept')}
          <Button size="xs" variant="outline" onClick={viewProblems}>
            {t('build.pdf.viewProblems')}
          </Button>
        </PaneNotice>
      )}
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
    <div role="status" className="flex h-full items-center justify-center gap-2 text-muted-foreground">
      <Spinner />
      {t('workspace.pdf.loading')}
    </div>
  ) : status.busy ? (
    <div role="status" className="flex h-full items-center justify-center gap-2 text-muted-foreground">
      <Spinner />
      {t('build.pdf.building')}
    </div>
  ) : (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">{failed ? <CircleAlertIcon /> : <FileIcon />}</EmptyMedia>
        <EmptyTitle>{failed ? t('build.phase.failed') : t('workspace.pdf.empty')}</EmptyTitle>
        <EmptyDescription>{failed ? t('build.pdf.failedNoPdf') : t('workspace.pdf.emptyDescription')}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        {failed && (
          <Button size="sm" variant="outline" onClick={viewProblems}>
            {t('build.pdf.viewProblems')}
          </Button>
        )}
        <Button size="sm" onClick={build.requestBuild} disabled={build.starting}>
          <PlayIcon data-icon="inline-start" />
          {t('build.toolbar.build')}
        </Button>
      </EmptyContent>
    </Empty>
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
