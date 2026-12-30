import { useTranslation } from 'react-i18next';
import { useResearchSession } from '../api';

/** What was searched in a session, with the queries as they were run (ADR-0013). */
export function ResearchSessionSummary({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const { t, i18n } = useTranslation();
  const session = useResearchSession(projectId, sessionId).data;
  if (!session) return null;
  const { counts } = session;
  const number = new Intl.NumberFormat(i18n.language);
  return (
    <section aria-label={session.name} className="mt-3 border-t border-border pt-3 text-[13px] leading-5">
      <h4 className="font-medium text-pretty break-words">{session.name}</h4>
      <p className="text-muted-foreground tabular-nums">
        {t(`views.library.proposals.session.status.${session.status}`)} ·{' '}
        {(['examined', 'candidates', 'duplicates', 'accepted'] as const).map((key) => t(`views.library.proposals.session.${key}`, { count: counts[key], total: number.format(counts[key]) })).join(', ')}
      </p>
      {session.objective && <p className="mt-1 text-pretty break-words">{session.objective}</p>}
      {session.notes && <p className="mt-1 text-pretty break-words whitespace-pre-wrap text-muted-foreground">{session.notes}</p>}
      {session.queries.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{t('views.library.proposals.session.queries', { count: session.queries.length })}</summary>
          <ul className="mt-1 flex flex-col gap-2">
            {session.queries.map((q) => (
              <li key={q.id}>
                <code className="block font-mono text-[12px] break-words">{q.query}</code>
                <span className="text-muted-foreground tabular-nums">
                  {[
                    q.database,
                    q.filters,
                    q.platformTotal != null && t('views.library.proposals.session.reported', { total: number.format(q.platformTotal) }),
                    t('views.library.proposals.session.examined', { count: q.examined, total: number.format(q.examined) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
