import { CheckIcon, ExternalLinkIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { plainText } from '@/features/bibliography/lib/format';
import { PROVIDER_NAMES } from '@/features/research/lib/providers';
import type { ReferenceProposal } from '@/lib/api-contract';
import { formatRelativeTime } from '@/lib/format';
import { useCorrectProposal, useDecideProposal, type ProposalDecision } from '../api';
import { authorList } from '../lib/reference';
import { useLibraryErrorMessage } from '../use-library-error';

const SOURCES: Record<string, string> = PROVIDER_NAMES;

interface ProposalRowProps {
  proposal: ReferenceProposal;
  selected: boolean;
  onSelect: (selected: boolean) => void;
  useInProject: boolean;
}

export function ProposalRow({ proposal, selected, onSelect, useInProject }: ProposalRowProps) {
  const { t, i18n } = useTranslation();
  const title = proposal.title ? plainText(proposal.title) : proposal.citekey;
  const pending = proposal.status === 'pending';
  const facts = [
    proposal.projectName,
    proposal.classification,
    proposal.analysisLevel && t(`views.library.proposals.analysis.${proposal.analysisLevel}`),
    proposal.fullText && proposal.fullText !== 'unknown' && t(`views.library.proposals.fullText.${proposal.fullText}`),
    proposal.verification === 'pending' && t('views.library.proposals.unverified'),
  ].filter(Boolean);
  return (
    <li className="flex gap-3 border-b border-border px-4 py-3">
      {pending && <Checkbox className="mt-0.5" checked={selected} onCheckedChange={(v) => onSelect(v === true)} aria-label={t('views.library.proposals.select', { title })} />}
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-snug font-semibold text-pretty break-words">{title}</p>
        {proposal.author && <p className="mt-1 text-[12.5px] text-pretty break-words text-foreground/80">{authorList(plainText(proposal.author), i18n.language)}</p>}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
          {proposal.year && <span className="tabular-nums">{proposal.year}</span>}
          <span>{proposal.sources.map((s) => SOURCES[s] ?? s).join(', ')}</span>
          <span>{formatRelativeTime(proposal.createdAt, i18n.language)}</span>
          {proposal.sourceUrl && (
            <a href={proposal.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
              {t('views.library.proposals.open')}
              <ExternalLinkIcon aria-hidden strokeWidth={1.5} className="size-3" />
            </a>
          )}
        </p>
        {facts.length > 0 && <p className="mt-1 text-[12px] text-pretty break-words text-muted-foreground">{facts.join(' · ')}</p>}
        {proposal.note && (
          <p className="mt-2 border-l-2 border-border pl-2 text-[12.5px] text-pretty break-words">
            <span className="text-muted-foreground">{t('views.library.proposals.note', { client: proposal.clientLabel ?? 'MCP' })} </span>
            {proposal.note}
          </p>
        )}
        {proposal.summary && (
          <details className="mt-2 text-[12.5px]">
            <summary className="cursor-pointer text-[12px] text-muted-foreground hover:text-foreground">{t('views.library.proposals.summary')}</summary>
            <p className="mt-1 text-pretty break-words">{proposal.summary}</p>
          </details>
        )}
        <BibtexDetails proposal={proposal} />
        {pending ? (
          <Actions proposal={proposal} title={title} useInProject={useInProject} />
        ) : (
          proposal.decisionReason && <p className="mt-2 text-[12.5px] text-pretty break-words">{t('views.library.proposals.reasonGiven', { reason: proposal.decisionReason })}</p>
        )}
      </div>
    </li>
  );
}

function BibtexDetails({ proposal }: { proposal: ReferenceProposal }) {
  const { t } = useTranslation();
  const correct = useCorrectProposal();
  const errorMessage = useLibraryErrorMessage();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-[12px] text-muted-foreground hover:text-foreground">BibTeX</summary>
      {draft === null ? (
        <>
          <pre className="mt-1 overflow-x-auto bg-surface p-2 font-mono text-[11.5px] leading-relaxed">{proposal.bibtex}</pre>
          {proposal.originalBibtex && <p className="mt-1 text-[12px] text-muted-foreground">{t('views.library.proposals.corrected')}</p>}
          {proposal.status === 'pending' && (
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => setDraft(proposal.bibtex)}>
              {t('views.library.proposals.edit')}
            </Button>
          )}
        </>
      ) : (
        <>
          <textarea
            aria-label="BibTeX"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={9}
            spellCheck={false}
            className="mt-1 w-full rounded-md border border-input bg-transparent p-2 font-mono text-[11.5px] leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
          {correct.error != null && (
            <p role="alert" className="mt-1 text-[12px] text-destructive">
              {errorMessage(correct.error)}
            </p>
          )}
          <div className="mt-1 flex gap-2">
            <Button size="sm" disabled={correct.isPending || !draft.trim()} onClick={() => correct.mutate({ proposalId: proposal.id, bibtex: draft }, { onSuccess: () => setDraft(null) })}>
              {t('views.library.proposals.save')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                correct.reset();
                setDraft(null);
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </>
      )}
    </details>
  );
}

function Actions({ proposal, title, useInProject }: { proposal: ReferenceProposal; title: string; useInProject: boolean }) {
  const { t } = useTranslation();
  const decide = useDecideProposal();
  const errorMessage = useLibraryErrorMessage();
  const [reason, setReason] = useState<string | null>(null);
  const { match } = proposal;
  const run = (choice: ProposalDecision) =>
    decide.mutate(
      { proposalId: proposal.id, choice },
      {
        onSuccess: (decided) => {
          if (choice.decision === 'accept') toast({ tone: 'success', title: t('views.library.proposals.accepted', { key: decided.citekey }) });
        },
        onError: (error) => toast({ tone: 'error', title: t('views.library.proposals.failed'), description: errorMessage(error) }),
      },
    );
  const acceptText = t(match ? 'views.library.proposals.match.create' : 'views.library.proposals.accept');
  const resolve = (resolution: 'link' | 'replace') => run({ decision: 'accept', resolution, referenceId: match!.referenceId, useInProject });
  return (
    <>
      {match && (
        <p className="mt-2 text-[12.5px] text-pretty break-words">
          {t(`views.library.proposals.match.${match.kind}`, { key: match.citekey, year: match.year ?? '—', doi: match.doi ?? '—' })}
        </p>
      )}
      {reason !== null && (
        <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={t('views.library.proposals.reason')} aria-label={t('views.library.proposals.reason')} className="mt-2 h-7 text-[12.5px]" />
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {match?.kind !== 'same' && (
          <Button size="sm" disabled={decide.isPending} onClick={() => run({ decision: 'accept', useInProject })} aria-label={`${acceptText}: ${title}`}>
            <CheckIcon data-icon="inline-start" />
            {acceptText}
          </Button>
        )}
        {match && (
          <>
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => resolve('link')}>
              {t('views.library.proposals.match.link')}
            </Button>
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => resolve('replace')} title={t('views.library.proposals.match.replaceHint')}>
              {t('views.library.proposals.match.replace', { key: match.citekey })}
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={decide.isPending}
          onClick={() => run({ decision: 'reject', reason: reason?.trim() || undefined })}
          aria-label={t('views.library.proposals.rejectLabel', { title })}
        >
          {t('views.library.proposals.reject')}
        </Button>
        {reason === null && (
          <Button size="sm" variant="ghost" onClick={() => setReason('')}>
            {t('views.library.proposals.addReason')}
          </Button>
        )}
      </div>
    </>
  );
}
