import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
import type { ReferenceProposal } from '@/lib/api-contract';
import { useDecideProposal, useDecideProposals } from './api';
import type { LibraryState } from './components/use-library-state';
import { useLibraryErrorMessage } from './use-library-error';

export type Resolution = 'create' | 'link' | 'replace';

/** Accepting and dismissing proposals, from the pane, the selection bar or a row's menu. */
export function useProposalDecisions({ rows, open, setOpen, setSelection }: Pick<LibraryState, 'rows' | 'open' | 'setOpen' | 'setSelection'>) {
  const { t } = useTranslation();
  const one = useDecideProposal();
  const many = useDecideProposals();
  const errorMessage = useLibraryErrorMessage();
  const [useInProject, setUseInProject] = useState(true);
  const [useCollection, setUseCollection] = useState(true);
  const onError = (error: unknown) => toast({ tone: 'error', title: t('views.library.proposals.failed'), description: errorMessage(error) });

  /** After a decision the pane moves to the next row, so that a list is reviewed without going back to it. */
  const moveOn = (decided: readonly string[]) => {
    if (!open || !decided.includes(open.id)) return;
    const at = rows.findIndex((r) => r.id === open.id);
    const left = (r: { id: string }) => !decided.includes(r.id);
    setOpen((rows.slice(at).find(left) ?? rows.slice(0, Math.max(0, at)).findLast(left))?.id ?? null);
  };

  return {
    pending: one.isPending || many.isPending,
    useInProject,
    setUseInProject,
    useCollection,
    setUseCollection,
    accept: (proposal: ReferenceProposal, resolution: Resolution = 'create') =>
      one.mutate(
        { proposalId: proposal.id, choice: { decision: 'accept', useInProject, ...(proposal.collectionId && { useCollection }), ...(resolution !== 'create' && { resolution, referenceId: proposal.match!.referenceId }) } },
        {
          onSuccess: (decided) => {
            moveOn([proposal.id]);
            toast({ tone: 'success', title: t('views.library.proposals.accepted', { key: decided.citekey }) });
          },
          onError,
        },
      ),
    dismiss: (proposal: ReferenceProposal, reason?: string) => one.mutate({ proposalId: proposal.id, choice: { decision: 'reject', reason } }, { onSuccess: () => moveOn([proposal.id]), onError }),
    decideMany: (decision: 'accept' | 'reject', proposalIds: string[], reason?: string) =>
      many.mutate(
        { decision, proposalIds, useInProject, useCollection, reason },
        {
          onSuccess: (decisions) => {
            const left = decisions.filter((d) => d.code).length;
            moveOn(decisions.filter((d) => !d.code).map((d) => d.proposalId));
            setSelection(new Set());
            toast({
              tone: left > 0 ? 'info' : 'success',
              title: t(`views.library.proposals.batch.${decision}ed`, { count: decisions.length - left }),
              description: left > 0 ? t('views.library.proposals.batch.left', { count: left }) : undefined,
            });
          },
          onError,
        },
      ),
  };
}
export type ProposalDecisions = ReturnType<typeof useProposalDecisions>;
