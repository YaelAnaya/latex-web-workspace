import { RefreshCwIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { Button } from '@/components/ui/button';
import { PanelHeader } from '@/features/projects/components/Explorer';
import type { ProposalSummary } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { useProposals } from '../api';
import { ALL_PROPOSALS, effectiveStatus, formatCountdown, hasDeadline, PROPOSAL_STATUS, proposerName, remainingMs } from '../lib/proposals';
import { useFormatClient } from '../use-format-client';
import { useNow } from '../use-now';
import { ActivitySection } from './ActivityLog';
import { LoadMore } from './LoadMore';
import { ProposalDialog } from './ProposalDialog';
import { ProposalStatusBadge } from './ProposalStatusBadge';

const FILTERS = [PROPOSAL_STATUS.PENDING, ALL_PROPOSALS] as const;
type Filter = (typeof FILTERS)[number];

/** Agent patch proposals waiting for (or past) a human decision, plus the audit activity (FR-18). */
export function ProposalsPanel({ projectId, research }: { projectId: string; /** The project's searches, above the activity (R2-02). */ research?: ReactNode }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>(PROPOSAL_STATUS.PENDING);
  const [openId, setOpenId] = useState<string | null>(null);
  const proposals = useProposals(projectId, filter);
  const now = useNow();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('integrations.proposals.title')}>
        <IconButton label={t('integrations.proposals.refresh')} size="icon-xs" disabled={proposals.isFetching} onClick={() => void proposals.refetch()}>
          <RefreshCwIcon className={proposals.isFetching ? 'animate-spin motion-reduce:animate-none' : undefined} />
        </IconButton>
      </PanelHeader>
      <div role="group" aria-label={t('integrations.proposals.filterLabel')} className="flex gap-1 px-3 pb-2">
        {FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
            className={cn(
              'rounded-md px-2 py-0.5 text-[12px] outline-none focus-visible:outline-2 focus-visible:outline-ring',
              filter === value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t(value === ALL_PROPOSALS ? 'integrations.proposals.filterAll' : 'integrations.proposals.filterPending')}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {proposals.isError && !proposals.data ? (
          <InlineError title={t('integrations.proposals.loadError')} error={proposals.error} onRetry={() => void proposals.refetch()} retrying={proposals.isFetching} />
        ) : !proposals.data ? (
          <PanelSkeleton variant="lines" label={t('common.loading')} />
        ) : proposals.data.length === 0 ? (
          <EmptyState
            size="panel"
            illustration="proposals"
            title={t(filter === ALL_PROPOSALS ? 'integrations.proposals.emptyAll' : 'integrations.proposals.emptyPending')}
            description={t('integrations.proposals.emptyPendingDescription')}
            actions={
              filter !== ALL_PROPOSALS && (
                <Button size="sm" variant="outline" onClick={() => setFilter(ALL_PROPOSALS)}>
                  {t('integrations.proposals.viewAll')}
                </Button>
              )
            }
          />
        ) : (
          <>
            {proposals.isError && !proposals.isFetchNextPageError && (
              <InlineError title={t('integrations.proposals.loadError')} error={proposals.error} onRetry={() => void proposals.refetch()} retrying={proposals.isFetching} />
            )}
            <ul aria-label={t('integrations.proposals.title')}>
              {proposals.data.map((proposal) => (
                <li key={proposal.id}>
                  <ProposalRow proposal={proposal} now={now} onOpen={() => setOpenId(proposal.id)} />
                </li>
              ))}
            </ul>
            <LoadMore
              hasNextPage={proposals.hasNextPage}
              isFetchingNextPage={proposals.isFetchingNextPage}
              isError={proposals.isFetchNextPageError}
              onLoadMore={() => void proposals.fetchNextPage()}
            />
          </>
        )}
        {research}
        <ActivitySection projectId={projectId} />
      </div>
      <ProposalDialog projectId={projectId} proposalId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

function ProposalRow({ proposal, now, onOpen }: { proposal: ProposalSummary; now: number; onOpen: () => void }) {
  const { t } = useTranslation();
  const status = effectiveStatus(proposal, now);
  const formatClient = useFormatClient();
  const agent = formatClient(proposal.proposerKind, proposal.proposerLabel) ?? t('integrations.proposals.unknownAgent');
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('integrations.proposals.review', { path: proposal.path })}
      className="flex w-full flex-col gap-0.5 border-t border-border px-3 py-2 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={proposal.path}>
          {proposal.path}
        </span>
        <ProposalStatusBadge status={status} />
      </span>
      <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <span className="truncate" title={proposerName(proposal)}>
          {t('integrations.proposals.by', { agent })}
        </span>
        {proposal.additions !== null && proposal.deletions !== null && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0 tabular-nums">{t('integrations.proposals.lines', { additions: proposal.additions, deletions: proposal.deletions })}</span>
          </>
        )}
      </span>
      {hasDeadline(status) && (
        <span className="text-[12px] text-muted-foreground tabular-nums">
          {t(status === PROPOSAL_STATUS.APPROVED ? 'integrations.proposals.applyIn' : 'integrations.proposals.expiresIn', { time: formatCountdown(remainingMs(proposal.expiresAt, now)) })}
        </span>
      )}
    </button>
  );
}
