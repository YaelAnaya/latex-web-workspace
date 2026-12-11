import { isApiError } from '@latexws/api-client';
import { CheckIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { DiffContent } from '@/features/git/components/DiffView';
import type { Proposal } from '@/lib/api-contract';
import { formatDateTime } from '@/lib/format';
import { useErrorMessage } from '@/lib/use-error-message';
import { useApproveProposal, useDiskHash, useProposal, useRejectProposal } from '../api';
import { canDecide, effectiveStatus, formatCountdown, hasDeadline, PROPOSAL_STATUS, proposalWarnings, remainingMs, type ProposalStatus } from '../lib/proposals';
import { useBufferInfo } from '../use-buffer-info';
import { useFormatClient } from '../use-format-client';
import { useNow } from '../use-now';
import { ProposalStatusBadge } from './ProposalStatusBadge';

const PROPOSAL_ERROR = {
  DIGEST_MISMATCH: 'PROPOSAL_DIGEST_MISMATCH',
  SELF_APPROVAL: 'SELF_APPROVAL_FORBIDDEN',
  EXPIRED: 'PROPOSAL_EXPIRED',
  STATE_CHANGED: 'PROPOSAL_STATE_CHANGED',
} as const;

const ERROR_KEYS = {
  [PROPOSAL_ERROR.DIGEST_MISMATCH]: 'integrations.proposals.detail.errors.digestMismatch',
  [PROPOSAL_ERROR.SELF_APPROVAL]: 'integrations.proposals.detail.errors.selfApproval',
  [PROPOSAL_ERROR.EXPIRED]: 'integrations.proposals.detail.errors.expired',
  [PROPOSAL_ERROR.STATE_CHANGED]: 'integrations.proposals.detail.errors.stateChanged',
} as const;

/** Human review of one agent patch proposal (FR-18): exact path, actor, hashes, diff, approve/reject. */
export function ProposalDialog({ projectId, proposalId, onClose }: { projectId: string; proposalId: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={proposalId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t('integrations.proposals.detail.title')}</DialogTitle>
          <DialogDescription className="text-[12px]">{t('integrations.proposals.detail.description')}</DialogDescription>
        </DialogHeader>
        {proposalId && <ProposalLoader key={proposalId} projectId={projectId} proposalId={proposalId} />}
      </DialogContent>
    </Dialog>
  );
}

function ProposalLoader({ projectId, proposalId }: { projectId: string; proposalId: string }) {
  const { t } = useTranslation();
  const query = useProposal(projectId, proposalId);
  if (query.isError && !query.data) {
    return <ErrorState title={t('integrations.proposals.detail.loadError')} error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!query.data) return <LoadingState />;
  return <ProposalReview projectId={projectId} proposal={query.data} />;
}

function ProposalReview({ projectId, proposal }: { projectId: string; proposal: Proposal }) {
  const { t, i18n } = useTranslation();
  const errorMessage = useErrorMessage();
  const now = useNow();
  const approve = useApproveProposal(projectId);
  const reject = useRejectProposal(projectId);
  const [confirmReject, setConfirmReject] = useState(false);

  const status = effectiveStatus(proposal, now);
  const decidable = canDecide(proposal, now);
  const buffer = useBufferInfo(proposal.path);
  const diskHash = useDiskHash(projectId, proposal.path, status === PROPOSAL_STATUS.PENDING || status === PROPOSAL_STATUS.APPROVED);
  const warnings = status === PROPOSAL_STATUS.PENDING || status === PROPOSAL_STATUS.APPROVED ? proposalWarnings({ proposalBaseHash: proposal.baseHash, buffer, diskHash }) : [];
  const busy = approve.isPending || reject.isPending;

  const failure = approve.error ?? reject.error;
  const failureText = (() => {
    if (!failure) return null;
    const known = isApiError(failure) ? ERROR_KEYS[failure.code as keyof typeof ERROR_KEYS] : undefined;
    return known ? t(known) : errorMessage(failure);
  })();

  const onApprove = () => {
    approve.reset();
    reject.reset();
    // Exactly what is on screen: the digest and base hash of the proposal being reviewed.
    approve.mutate({ proposalId: proposal.id, digest: proposal.digest, baseHash: proposal.baseHash });
  };

  const onReject = () => {
    approve.reset();
    reject.reset();
    reject.mutate(proposal.id);
  };

  const formatClient = useFormatClient();
  const proposer = formatClient(proposal.proposerKind, proposal.proposerLabel) ?? t('integrations.proposals.unknownAgent');
  const approvedBy = formatClient(proposal.approvedByKind, proposal.approvedByLabel);

  return (
    <>
      <div className="flex min-h-0 flex-col gap-3 overflow-auto pr-1">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]">
          <Fact label={t('integrations.proposals.detail.file')}>
            <code className="font-mono break-all">{proposal.path}</code>
          </Fact>
          <Fact label={t('integrations.proposals.detail.proposer')}>
            <span>{proposer}</span>
          </Fact>
          {approvedBy && (
            <Fact label={t('integrations.proposals.detail.approvedBy')}>
              <span>{approvedBy}</span>
            </Fact>
          )}
          <Fact label={t('integrations.proposals.detail.state')}>
            <ProposalStatusBadge status={status} />
          </Fact>
          {hasDeadline(status) && (
            <Fact label={t('integrations.proposals.detail.deadline')}>
              <span className="tabular-nums">
                {t(status === PROPOSAL_STATUS.APPROVED ? 'integrations.proposals.detail.deadlineApproved' : 'integrations.proposals.detail.deadlinePending', {
                  time: formatCountdown(remainingMs(proposal.expiresAt, now)),
                })}
              </span>
            </Fact>
          )}
          <Fact label={t('integrations.proposals.detail.createdAt')}>
            <time dateTime={proposal.createdAt}>{formatDateTime(proposal.createdAt, i18n.language)}</time>
          </Fact>
          <Fact label={t('integrations.proposals.detail.baseHash')}>
            <code className="font-mono text-[12px] break-all" data-testid="proposal-base-hash">
              {proposal.baseHash}
            </code>
          </Fact>
          <Fact label={t('integrations.proposals.detail.digest')}>
            <code className="font-mono text-[12px] break-all" data-testid="proposal-digest">
              {proposal.digest}
            </code>
          </Fact>
        </dl>

        {warnings.map((warning) => (
          <Alert key={warning} className="border-warning/60">
            <TriangleAlertIcon className="text-warning" />
            <AlertDescription>{t(`integrations.proposals.detail.warnings.${warning}`)}</AlertDescription>
          </Alert>
        ))}

        <section aria-labelledby={`diff-${proposal.id}`} className="flex min-h-0 flex-col gap-1.5">
          <h3 id={`diff-${proposal.id}`} className="text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">
            {t('integrations.proposals.detail.diff')}
          </h3>
          {proposal.unifiedDiff === null ? (
            <p className="rounded-md border border-border p-3 text-[13px] text-muted-foreground">{t('integrations.proposals.detail.purged')}</p>
          ) : (
            <div className="flex max-h-[45vh] min-h-32 flex-col">
              <DiffContent diff={{ path: proposal.path, text: proposal.unifiedDiff, binary: false, truncated: false, untracked: false }} />
            </div>
          )}
        </section>

        {failureText && (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertDescription>{failureText}</AlertDescription>
          </Alert>
        )}
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        <StatusHint status={status} decidable={decidable} />
        <Button variant="outline" disabled={!decidable || busy} onClick={() => setConfirmReject(true)}>
          {reject.isPending ? <Spinner role="presentation" aria-label={undefined} data-icon="inline-start" /> : <XIcon data-icon="inline-start" />}
          {reject.isPending ? t('integrations.proposals.detail.rejecting') : t('integrations.proposals.detail.reject')}
        </Button>
        <Button disabled={!decidable || busy || proposal.unifiedDiff === null} onClick={onApprove}>
          {approve.isPending ? <Spinner role="presentation" aria-label={undefined} data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
          {approve.isPending ? t('integrations.proposals.detail.approving') : t('integrations.proposals.detail.approve')}
        </Button>
      </footer>

      <AlertDialog open={confirmReject} onOpenChange={setConfirmReject}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('integrations.proposals.rejectConfirm.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('integrations.proposals.rejectConfirm.description', { path: proposal.path })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onReject}>
              {t('integrations.proposals.rejectConfirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

/** One line explaining the final/ongoing state once decisions are closed. */
function StatusHint({ status, decidable }: { status: ProposalStatus; decidable: boolean }) {
  const { t } = useTranslation();
  if (decidable) return null;
  return (
    <p role="status" className="mr-auto min-w-0 text-[12px] text-muted-foreground">
      {status === PROPOSAL_STATUS.PENDING ? t('integrations.proposals.detail.closed') : t(`integrations.proposals.detail.hints.${status}`)}
    </p>
  );
}
