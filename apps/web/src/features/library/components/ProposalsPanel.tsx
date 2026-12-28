import { CheckIcon, ExternalLinkIcon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { plainText } from '@/features/bibliography/lib/format';
import { PROVIDER_NAMES } from '@/features/research/lib/providers';
import type { ReferenceProposal } from '@/lib/api-contract';
import { formatRelativeTime } from '@/lib/format';
import { useDecideProposal, useReferenceProposals } from '../api';
import { authorList } from '../lib/reference';
import { useLibraryErrorMessage } from '../use-library-error';

const STROKE = 1.5;
const SOURCES: Record<string, string> = PROVIDER_NAMES;

/** References an agent suggests (ADR-0011). None is in the library until a person accepts it here. */
export function ProposalsPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const proposals = useReferenceProposals();
  const items = proposals.data;
  return (
    <aside aria-label={t('views.library.proposals.title')} className="flex w-[400px] min-w-0 shrink-0 flex-col border-l border-border bg-background">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold">{t('views.library.proposals.title')}</h2>
        <IconButton label={t('views.library.proposals.close')} onClick={onClose}>
          <XIcon strokeWidth={STROKE} />
        </IconButton>
      </header>
      {!items && proposals.error != null ? (
        <InlineError title={t('views.library.proposals.loadFailed')} error={proposals.error} onRetry={() => void proposals.refetch()} retrying={proposals.isFetching} />
      ) : !items ? (
        <PanelSkeleton rows={6} label={t('common.loading')} />
      ) : items.length === 0 ? (
        <p className="px-4 py-6 text-[13px] text-muted-foreground">{t('views.library.proposals.empty')}</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {items.map((proposal) => (
            <ProposalRow key={proposal.id} proposal={proposal} />
          ))}
        </ul>
      )}
    </aside>
  );
}

function ProposalRow({ proposal }: { proposal: ReferenceProposal }) {
  const { t, i18n } = useTranslation();
  const decide = useDecideProposal();
  const errorMessage = useLibraryErrorMessage();
  const title = proposal.title ? plainText(proposal.title) : proposal.citekey;
  const run = (decision: 'accept' | 'reject') =>
    decide.mutate(
      { proposalId: proposal.id, decision },
      {
        onSuccess: (decided) => {
          if (decision === 'accept') toast({ tone: 'success', title: t('views.library.proposals.accepted', { key: decided.citekey }) });
        },
        onError: (error) => toast({ tone: 'error', title: t('views.library.proposals.failed'), description: errorMessage(error) }),
      },
    );
  return (
    <li className="border-b border-border px-4 py-3">
      <p className="text-[13px] leading-snug font-semibold text-pretty break-words">{title}</p>
      {proposal.author && <p className="mt-1 text-[12.5px] text-pretty break-words text-foreground/80">{authorList(plainText(proposal.author), i18n.language)}</p>}
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
        {proposal.year && <span className="tabular-nums">{proposal.year}</span>}
        <span>{proposal.sources.map((s) => SOURCES[s] ?? s).join(', ')}</span>
        <span>{formatRelativeTime(proposal.createdAt, i18n.language)}</span>
        {proposal.sourceUrl && (
          <a href={proposal.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
            {t('views.library.proposals.open')}
            <ExternalLinkIcon aria-hidden strokeWidth={STROKE} className="size-3" />
          </a>
        )}
      </p>
      {proposal.note && (
        <p className="mt-2 border-l-2 border-border pl-2 text-[12.5px] text-pretty break-words">
          <span className="text-muted-foreground">{t('views.library.proposals.note', { client: proposal.clientLabel ?? 'MCP' })} </span>
          {proposal.note}
        </p>
      )}
      <details className="mt-2">
        <summary className="cursor-pointer text-[12px] text-muted-foreground hover:text-foreground">BibTeX</summary>
        <pre className="mt-1 overflow-x-auto bg-surface p-2 font-mono text-[11.5px] leading-relaxed">{proposal.bibtex}</pre>
      </details>
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={decide.isPending} onClick={() => run('accept')} aria-label={t('views.library.proposals.acceptLabel', { title })}>
          <CheckIcon data-icon="inline-start" />
          {t('views.library.proposals.accept')}
        </Button>
        <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => run('reject')} aria-label={t('views.library.proposals.rejectLabel', { title })}>
          {t('views.library.proposals.reject')}
        </Button>
      </div>
    </li>
  );
}
