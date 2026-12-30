import { ChevronDownIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PopoverSurface } from '@/components/app/PopoverSurface';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import type { ReferenceProposal } from '@/lib/api-contract';
import type { ProposalDecisions } from '../use-proposal-decisions';

/** Dismisses at once; the arrow asks for a reason first. */
function DismissButton({ disabled, onDismiss }: { disabled: boolean; onDismiss: (reason?: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <span className="flex">
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => onDismiss()}>
        {t('views.library.proposals.reject')}
      </Button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button size="sm" variant="outline" disabled={disabled} aria-label={t('views.library.proposals.rejectWithReason')} title={t('views.library.proposals.rejectWithReason')} className="-ml-px px-1.5">
            <ChevronDownIcon strokeWidth={1.5} />
          </Button>
        </Popover.Trigger>
        <PopoverSurface label={t('views.library.proposals.rejectWithReason')} align="end" className="w-80">
          <form
            className="flex items-center gap-2 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!reason.trim()) return;
              onDismiss(reason.trim());
              setReason('');
              setOpen(false);
            }}
          >
            <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={t('views.library.proposals.reason')} aria-label={t('views.library.proposals.reason')} className="h-7 min-w-0 flex-1 text-[13px]" />
            <Button size="sm" type="submit" disabled={!reason.trim()}>
              {t('views.library.proposals.reject')}
            </Button>
          </form>
        </PopoverSurface>
      </Popover.Root>
    </span>
  );
}

function Choice({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  const id = useId();
  return (
    <span className="flex min-w-0 items-center gap-2 text-[13px]">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <label htmlFor={id} className="min-w-0 truncate">
        {children}
      </label>
    </span>
  );
}

/** Above the content of the pane, so that the buttons stay in place while reviewing in a row and toasts never cover them. */
export function DecisionBar({ proposal, decisions }: { proposal: ReferenceProposal; decisions: ProposalDecisions }) {
  const { t } = useTranslation();
  const { match } = proposal;
  const busy = decisions.pending;
  return (
    <div role="toolbar" aria-label={t('views.library.proposals.decide')} className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-1.5">
      {proposal.projectId && <Choice checked={decisions.useInProject} onChange={decisions.setUseInProject}>{t('views.library.proposals.useInNamed', { project: proposal.projectName })}</Choice>}
      {proposal.collectionId && <Choice checked={decisions.useCollection} onChange={decisions.setUseCollection}>{t('views.library.proposals.fileInNamed', { collection: proposal.collectionName })}</Choice>}
      <span className="flex-1" />
      <DismissButton disabled={busy} onDismiss={(reason) => decisions.dismiss(proposal, reason)} />
      {match ? (
        <>
          {match.kind !== 'same' && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => decisions.accept(proposal)}>
              {t('views.library.proposals.match.create')}
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => decisions.accept(proposal, 'link')}>
            {t('views.library.proposals.match.link')}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => decisions.accept(proposal, 'replace')} title={t('views.library.proposals.match.replaceHint')} className="max-w-full">
            <span className="truncate">{t('views.library.proposals.match.replace', { key: match.citekey })}</span>
          </Button>
        </>
      ) : (
        <Button size="sm" disabled={busy} onClick={() => decisions.accept(proposal)}>
          {t('views.library.proposals.accept')}
        </Button>
      )}
    </div>
  );
}

/** The same decisions for the selected rows, in the selection bar. */
export function BatchDecision({ proposals, decisions }: { proposals: readonly ReferenceProposal[]; decisions: ProposalDecisions }) {
  const { t } = useTranslation();
  const ids = proposals.map((p) => p.id);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Button size="sm" disabled={decisions.pending} onClick={() => decisions.decideMany('accept', ids)}>
        {t('views.library.proposals.accept')}
      </Button>
      <DismissButton disabled={decisions.pending} onDismiss={(reason) => decisions.decideMany('reject', ids, reason)} />
      {proposals.some((p) => p.projectId) && <Choice checked={decisions.useInProject} onChange={decisions.setUseInProject}>{t('views.library.proposals.useInProject')}</Choice>}
      {proposals.some((p) => p.collectionId) && <Choice checked={decisions.useCollection} onChange={decisions.setUseCollection}>{t('views.library.proposals.fileInSuggested')}</Choice>}
    </span>
  );
}
