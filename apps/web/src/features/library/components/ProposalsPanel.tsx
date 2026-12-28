import { XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import type { ReferenceProposal } from '@/lib/api-contract';
import { useDecideProposals, useReferenceProposals, type ProposalStatus } from '../api';
import { useLibraryErrorMessage } from '../use-library-error';
import { ProposalRow } from './ProposalRow';
import { ResearchSessionSummary } from './ResearchSessionSummary';

const STATUSES: readonly ProposalStatus[] = ['pending', 'accepted', 'rejected'];
const SELECT_CLASS =
  'h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-1.5 text-[12.5px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

/** One entry per research session among the proposals, in the order they appear. */
function sessionsOf(items: readonly ReferenceProposal[]): { id: string; name: string; projectId: string }[] {
  const sessions = new Map<string, { id: string; name: string; projectId: string }>();
  for (const p of items) {
    if (p.sessionId && p.projectId) sessions.set(p.sessionId, { id: p.sessionId, name: p.sessionName ?? p.sessionId, projectId: p.projectId });
  }
  return [...sessions.values()];
}

/** The research inbox (ADR-0011, ADR-0013): none of it is in the library until a person accepts it here. */
export function ProposalsPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const ids = useId();
  const [status, setStatus] = useState<ProposalStatus>('pending');
  const [sessionId, setSessionId] = useState('');
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [useInProject, setUseInProject] = useState(true);
  const proposals = useReferenceProposals(status);
  const all = proposals.data;
  const sessions = sessionsOf(all ?? []);
  const session = sessions.find((s) => s.id === sessionId);
  const items = session ? all?.filter((p) => p.sessionId === session.id) : all;
  // Decided or filtered out since it was checked: no longer part of the selection.
  const selected = (items ?? []).filter((p) => selection.has(p.id)).map((p) => p.id);
  const reviewing = status === 'pending';

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selection);
    if (on) next.add(id);
    else next.delete(id);
    setSelection(next);
  };

  return (
    <aside aria-label={t('views.library.proposals.title')} className="flex w-[440px] min-w-0 shrink-0 flex-col border-l border-border bg-background">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold">{t('views.library.proposals.title')}</h2>
        <IconButton label={t('views.library.proposals.close')} onClick={onClose}>
          <XIcon strokeWidth={1.5} />
        </IconButton>
      </header>
      <div className="flex shrink-0 gap-2 border-b border-border px-4 py-2">
        <select aria-label={t('views.library.proposals.statusLabel')} value={status} onChange={(e) => setStatus(e.target.value as ProposalStatus)} className={SELECT_CLASS}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`views.library.proposals.status.${s}`)}
            </option>
          ))}
        </select>
        {sessions.length > 0 && (
          <select aria-label={t('views.library.proposals.sessionLabel')} value={session?.id ?? ''} onChange={(e) => setSessionId(e.target.value)} className={SELECT_CLASS}>
            <option value="">{t('views.library.proposals.allSessions')}</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {session && <ResearchSessionSummary key={session.id} projectId={session.projectId} sessionId={session.id} />}
      {reviewing && items && items.length > 0 && (
        <div className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-2 text-[12.5px]">
          {items.some((p) => p.projectId) && (
            <div className="flex items-center gap-2">
              <Checkbox id={`${ids}-use`} checked={useInProject} onCheckedChange={(v) => setUseInProject(v === true)} />
              <label htmlFor={`${ids}-use`}>{t('views.library.proposals.useInProject')}</label>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${ids}-all`}
              checked={selected.length === items.length ? true : selected.length > 0 ? 'indeterminate' : false}
              onCheckedChange={(v) => setSelection(v === true ? new Set(items.map((p) => p.id)) : new Set())}
            />
            <label htmlFor={`${ids}-all`}>{t('views.library.proposals.selectAll')}</label>
          </div>
          {selected.length > 0 && <BatchActions selected={selected} useInProject={useInProject} />}
        </div>
      )}
      {!items && proposals.error != null ? (
        <InlineError title={t('views.library.proposals.loadFailed')} error={proposals.error} onRetry={() => void proposals.refetch()} retrying={proposals.isFetching} />
      ) : !items ? (
        <PanelSkeleton rows={6} label={t('common.loading')} />
      ) : items.length === 0 ? (
        <p className="px-4 py-6 text-[13px] text-muted-foreground">{t(reviewing ? 'views.library.proposals.empty' : 'views.library.proposals.emptyDecided')}</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {items.map((proposal) => (
            <ProposalRow key={proposal.id} proposal={proposal} selected={selection.has(proposal.id)} onSelect={(on) => toggle(proposal.id, on)} useInProject={useInProject} />
          ))}
        </ul>
      )}
    </aside>
  );
}

function BatchActions({ selected, useInProject }: { selected: string[]; useInProject: boolean }) {
  const { t } = useTranslation();
  const decide = useDecideProposals();
  const errorMessage = useLibraryErrorMessage();
  const [reason, setReason] = useState('');
  const run = (decision: 'accept' | 'reject') =>
    decide.mutate(
      { decision, proposalIds: selected, useInProject, reason: decision === 'reject' && reason.trim() ? reason.trim() : undefined },
      {
        onSuccess: (decisions) => {
          const left = decisions.filter((d) => d.code).length;
          const count = decisions.length - left;
          toast({
            tone: left > 0 ? 'info' : 'success',
            title: t(`views.library.proposals.batch.${decision}ed`, { count }),
            description: left > 0 ? t('views.library.proposals.batch.left', { count: left }) : undefined,
          });
        },
        onError: (error) => toast({ tone: 'error', title: t('views.library.proposals.failed'), description: errorMessage(error) }),
      },
    );
  return (
    <div className="flex flex-col gap-2">
      <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={t('views.library.proposals.reason')} aria-label={t('views.library.proposals.reason')} className="h-7 text-[12.5px]" />
      <div className="flex gap-2">
        <Button size="sm" disabled={decide.isPending} onClick={() => run('accept')}>
          {t('views.library.proposals.batch.accept', { count: selected.length })}
        </Button>
        <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => run('reject')}>
          {t('views.library.proposals.batch.reject', { count: selected.length })}
        </Button>
      </div>
    </div>
  );
}
