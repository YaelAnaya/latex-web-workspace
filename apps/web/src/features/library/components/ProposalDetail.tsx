import { useTranslation } from 'react-i18next';
import { PROVIDER_NAMES } from '@/features/research/lib/providers';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { useCorrectProposal } from '../api';
import type { ProposalRow } from '../lib/library-row';
import { BibtexViewer } from './BibtexViewer';
import { ArticleFacts, ArticleHeading, ExternalLink, Fact, Facts } from './Facts';
import { ResearchSessionSummary } from './ResearchSessionSummary';

const SOURCES: Record<string, string> = PROVIDER_NAMES;

/** An agent's proposal: what it is, why it was proposed and the search it came from (ADR-0011, ADR-0013). */
export function ProposalDetail({ row }: { row: ProposalRow }) {
  const { t, i18n } = useTranslation();
  const p = row.proposal;
  const correct = useCorrectProposal();
  const { match } = p;
  return (
    <>
      <ArticleHeading row={row} />
      <div className="mt-3 flex max-w-[65ch] flex-col gap-2 text-[13px] leading-5 text-pretty break-words empty:hidden">
        {match && <p className="text-warning">{t(`views.library.proposals.match.${match.kind}`, { key: match.citekey, year: match.year ?? '—', doi: match.doi ?? '—' })}</p>}
        {p.decisionReason && <p>{t('views.library.proposals.reasonGiven', { reason: p.decisionReason })}</p>}
        {p.note && (
          <p>
            <span className="text-muted-foreground">{t('views.library.proposals.note', { client: p.clientLabel ?? 'MCP' })} </span>
            {p.note}
          </p>
        )}
        {p.summary && <p className="text-muted-foreground">{p.summary}</p>}
      </div>
      <Facts>
        <ArticleFacts row={row} doi={p.doi} />
        <Fact label={t('views.library.inspector.source')}>
          {p.sourceUrl ? <ExternalLink href={p.sourceUrl}>{p.sources.map((s) => SOURCES[s] ?? s).join(', ')}</ExternalLink> : p.sources.map((s) => SOURCES[s] ?? s).join(', ')}
        </Fact>
        {p.fullText && p.fullText !== 'unknown' && <Fact label={t('views.library.filters.fullText')}>{t(`views.library.proposals.fullText.${p.fullText}`)}</Fact>}
        {p.classification && <Fact label={t('views.library.filters.relevance')}>{p.classification}</Fact>}
        {(p.analysisLevel || p.verification === 'pending') && (
          <Fact label={t('views.library.filters.review')}>
            {[p.analysisLevel && t(`views.library.proposals.analysis.${p.analysisLevel}`), p.verification === 'pending' && t('views.library.proposals.unverified')].filter(Boolean).join('. ')}
          </Fact>
        )}
        {p.keywords && p.keywords.length > 0 && <Fact label={t('views.library.inspector.keywords')}>{p.keywords.join(', ')}</Fact>}
        {p.projectName && <Fact label={t('views.library.columns.project')}>{p.projectName}</Fact>}
        <Fact label={t('views.library.inspector.proposed')}>
          <time dateTime={p.createdAt} title={formatDateTime(p.createdAt, i18n.language)}>
            {formatRelativeTime(p.createdAt, i18n.language)}
          </time>
        </Fact>
      </Facts>
      {p.sessionId && p.projectId && <ResearchSessionSummary projectId={p.projectId} sessionId={p.sessionId} />}
      <div className="mt-5">
        <BibtexViewer
          text={row.bibtex}
          save={
            p.status === 'pending'
              ? {
                  run: (bibtex, done) => correct.mutate({ proposalId: p.id, bibtex }, { onSuccess: done }),
                  pending: correct.isPending,
                  error: correct.error,
                  reset: () => {
                    if (correct.isError) correct.reset();
                  },
                }
              : undefined
          }
        />
        {p.originalBibtex && <p className="mt-1.5 text-[12px] text-muted-foreground">{t('views.library.proposals.corrected')}</p>}
      </div>
    </>
  );
}
