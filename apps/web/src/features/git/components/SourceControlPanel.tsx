import { GitBranchIcon, GitCommitHorizontalIcon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useDirtyPaths, useEditorTabs } from '@/features/editor/editor-context';
import { PanelHeader } from '@/features/projects/components/Explorer';
import type { GitStatus } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { useGitEvents, useGitInit, useGitStage, useGitStatus, useGitUnstage } from '../api';
import { GIT_ERROR, isGitErrorCode, unsafeConfigKeys } from '../lib/errors';
import { branchLabel, effectiveDirtyPaths, GIT_SECTION, groupGitStatus, type GitRow } from '../lib/status';
import { ChangeSection } from './ChangeSection';
import { CommitForm } from './CommitForm';
import { DiffDialog, type DiffTarget } from './DiffView';
import { HistorySection } from './HistorySection';

/** Source control (FR-14): status, read-only diff, stage/unstage, local commit, history. */
export function SourceControlPanel({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  useGitEvents(projectId);
  const status = useGitStatus(projectId);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('workspace.git.title')}>
        <IconButton label={t('workspace.git.refresh')} size="icon-xs" disabled={status.isFetching} onClick={() => void status.refetch()}>
          <RefreshCwIcon className={status.isFetching ? 'animate-spin motion-reduce:animate-none' : undefined} />
        </IconButton>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        {status.isError && (isBlockingGitError(status.error) || !status.data) ? (
          <StatusFailure error={status.error} onRetry={() => void status.refetch()} retrying={status.isFetching} />
        ) : !status.data ? (
          <PanelSkeleton variant="lines" label={t('common.loading')} />
        ) : (
          <>
            {status.isError && <StatusFailure error={status.error} onRetry={() => void status.refetch()} retrying={status.isFetching} />}
            {!status.data.repository ? <NoRepository projectId={projectId} status={status.data} /> : <RepositoryView projectId={projectId} status={status.data} />}
          </>
        )}
      </div>
    </div>
  );
}

/** Git failures that are a state of the project (not a transient fault): they replace the panel instead of offering Retry. */
function isBlockingGitError(error: unknown): boolean {
  return isGitErrorCode(error, GIT_ERROR.NOT_TRUSTED) || isGitErrorCode(error, GIT_ERROR.CONFIG_UNSAFE) || isGitErrorCode(error, GIT_ERROR.UNAVAILABLE);
}

function StatusFailure({ error, onRetry, retrying }: { error: unknown; onRetry: () => void; retrying: boolean }) {
  const { t } = useTranslation();
  if (isGitErrorCode(error, GIT_ERROR.NOT_TRUSTED)) {
    return <EmptyState size="panel" illustration="history" title={t('workspace.git.notTrusted')} description={t('workspace.git.notTrustedDescription')} />;
  }
  if (isGitErrorCode(error, GIT_ERROR.CONFIG_UNSAFE)) {
    const keys = unsafeConfigKeys(error);
    return (
      <EmptyState
        size="panel"
        illustration="history"
        title={t('workspace.git.unsafeConfig')}
        description={t('workspace.git.unsafeConfigDescription')}
        actions={
          keys.length > 0 ? (
            <ul className="w-full text-left font-mono text-[12px]">
              {keys.map((key) => (
                <li key={key} className="truncate" title={key}>
                  {key}
                </li>
              ))}
            </ul>
          ) : undefined
        }
      />
    );
  }
  if (isGitErrorCode(error, GIT_ERROR.UNAVAILABLE)) {
    return <EmptyState size="panel" illustration="history" title={t('workspace.git.unavailable')} />;
  }
  return <InlineError title={t('workspace.git.loadError')} error={error} onRetry={onRetry} retrying={retrying} />;
}

function NoRepository({ projectId, status }: { projectId: string; status: GitStatus }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const init = useGitInit(projectId);
  const parent = status.parentRepository;
  return (
    <EmptyState
      size="panel"
      illustration="history"
      title={t('workspace.git.noRepository')}
      description={parent ? t('workspace.git.initParentDisabled') : t('workspace.git.noRepositoryDescription')}
      actions={
        <div className="flex flex-col items-center gap-2">
          <Button size="sm" disabled={parent || init.isPending} onClick={() => init.mutate()}>
            {init.isPending ? <Spinner data-icon="inline-start" /> : <GitCommitHorizontalIcon data-icon="inline-start" strokeWidth={1.5} />}
            {init.isPending ? t('workspace.git.initializing') : t('workspace.git.init')}
          </Button>
          {init.isError && (
            <p role="alert" className="text-[12px] text-error">
              {errorMessage(init.error)}
            </p>
          )}
        </div>
      }
    />
  );
}

function RepositoryView({ projectId, status }: { projectId: string; status: GitStatus }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const stage = useGitStage(projectId);
  const unstage = useGitUnstage(projectId);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);

  // Live from the editor session: the unsaved-changes hint follows buffers becoming dirty/clean without a Refresh.
  const localDirty = useDirtyPaths();
  const { readOnly } = useEditorTabs();
  const grouped = groupGitStatus(status, effectiveDirtyPaths(localDirty, status.dirtyPaths, readOnly));
  const busy = stage.isPending || unstage.isPending;
  const locked = status.blockedReason === 'operationInProgress' || status.blockedReason === 'conflicts';
  const actionError = stage.error ?? unstage.error;

  const runStage = (paths: string[]) => {
    unstage.reset();
    stage.mutate(paths);
  };
  const runUnstage = (paths: string[]) => {
    stage.reset();
    unstage.mutate(paths);
  };
  const openDiff = (row: GitRow) => setDiffTarget({ path: row.path, staged: row.section === GIT_SECTION.STAGED });

  return (
    <>
      <BranchLine status={status} />
      <div className="grid gap-2 px-3 pb-2">
        <BlockedNotice status={status} />
        {status.truncated && (
          <Alert>
            <TriangleAlertIcon />
            <AlertDescription>{t('workspace.git.truncated')}</AlertDescription>
          </Alert>
        )}
        {grouped.dirtyCount > 0 && (
          <p className="text-[12px] text-muted-foreground">{t('workspace.git.unsavedHint', { count: grouped.dirtyCount })}</p>
        )}
        {actionError && (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertDescription>{errorMessage(actionError)}</AlertDescription>
          </Alert>
        )}
      </div>
      <CommitForm projectId={projectId} status={status} />
      {grouped.total === 0 && <p className="border-t border-border px-3 py-3 text-[12px] text-muted-foreground">{t('workspace.git.noChanges')}</p>}
      {grouped.groups.map((group) => (
        <ChangeSection key={group.section} group={group} actionsDisabled={locked || busy} onOpenDiff={openDiff} onStage={runStage} onUnstage={runUnstage} />
      ))}
      <HistorySection projectId={projectId} />
      <DiffDialog projectId={projectId} target={diffTarget} onClose={() => setDiffTarget(null)} />
    </>
  );
}

function BranchLine({ status }: { status: GitStatus }) {
  const { t } = useTranslation();
  const label = branchLabel(status);
  const text =
    label.kind === 'detached'
      ? label.name
        ? t('workspace.git.detachedAt', { id: label.name })
        : t('workspace.git.detachedUnknown')
      : label.kind === 'branch'
        ? t('workspace.git.branch', { name: label.name })
        : t('workspace.git.noBranch');
  return (
    <p className="flex items-center gap-1.5 px-3 pb-2 text-[13px]">
      <GitBranchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate font-medium" title={text}>
        {text}
      </span>
      {status.initial && <span className="shrink-0 text-[12px] text-muted-foreground">· {t('workspace.git.noCommitsYet')}</span>}
    </p>
  );
}

function BlockedNotice({ status }: { status: GitStatus }) {
  const { t } = useTranslation();
  if (!status.blockedReason) return null;
  const message =
    status.blockedReason === 'detachedHead'
      ? t('workspace.git.blocked.detachedHead')
      : status.blockedReason === 'conflicts'
        ? t('workspace.git.blocked.conflicts')
        : status.operation
          ? t('workspace.git.blocked.operationInProgress', { operation: t(`workspace.git.operation.${status.operation}`) })
          : t('workspace.git.blocked.operationInProgressGeneric');
  return (
    <Alert>
      <TriangleAlertIcon />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
