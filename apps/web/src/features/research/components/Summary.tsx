import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ResearchFinding, ResearchSession } from '@/lib/api-contract';
import { articleRows, mainSession } from '../lib/articles';
import type { ResearchView } from '../lib/findings';
import { PaneHeader } from './Panes';

/** The dimensions listed before the matrix. */
const TOP = 5;

const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h3 className="mb-1.5 text-[12px] text-muted-foreground">{title}</h3>
    {children}
  </section>
);

/** What the research looks for and how far it is. It takes the place of the detail, only when asked for. */
export function SummaryPane({ findings, sessions, onView, onClose }: { findings: readonly ResearchFinding[]; sessions: readonly ResearchSession[]; onView: (view: ResearchView) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const session = mainSession(sessions);
  const articles = articleRows(findings, []);
  const evidence = articles.flatMap((a) => a.evidence);
  const by = new Map<string, { name: string; articles: number }>();
  for (const name of articles.flatMap((a) => a.dimensions)) {
    const seen = by.get(name.toLowerCase());
    by.set(name.toLowerCase(), { name: seen?.name ?? name, articles: (seen?.articles ?? 0) + 1 });
  }
  const dimensions = [...by.values()].sort((a, b) => b.articles - a.articles || a.name.localeCompare(b.name));
  const of = (count: number, total: number) => t('research.filter.shown', { shown: count, total });
  const figures: [ResearchView, string, string | number][] = [
    ['partial', t('research.summary.read'), of(articles.filter((a) => a.review?.coverage === 'full_text').length, articles.length)],
    ['pending', t('research.summary.checked'), of(evidence.filter((f) => f.status === 'accepted').length, evidence.length)],
    ['gaps', t('research.views.gaps'), findings.filter((f) => f.kind === 'gap').length],
    ['searches', t('research.views.searches'), sessions.length],
  ];
  return (
    <>
      <PaneHeader title={t('research.summary.title')} onClose={onClose} />
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-6">
        <Block title={t('research.summary.goal')}>
          {session ? (
            <>
              <p className="max-w-[70ch] text-[13px] leading-5 text-pretty break-words">{session.objective || session.name}</p>
              {session.databases.length > 0 && <p className="mt-1.5 text-[12px] text-pretty text-muted-foreground">{session.databases.join(', ')}</p>}
            </>
          ) : (
            <p className="text-[13px] text-pretty text-muted-foreground">{t('research.summary.noGoal')}</p>
          )}
        </Block>
        <Block title={t('research.summary.progress')}>
          <ul>
            {figures.map(([view, label, value]) => (
              <li key={view}>
                <button type="button" onClick={() => onView(view)} className="-mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] items-center gap-3 px-1.5 text-left text-[13px] outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                  <span className="min-w-0 flex-1">{label}</span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{value}</span>
                </button>
              </li>
            ))}
          </ul>
        </Block>
        {dimensions.length > 0 && (
          <Block title={t('research.summary.dimensions')}>
            <ul>
              {dimensions.slice(0, TOP).map((d) => (
                <li key={d.name} className="flex min-h-7 items-center gap-3 text-[13px]">
                  <span className="min-w-0 flex-1 truncate" title={d.name}>
                    {d.name}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{d.articles}</span>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => onView('matrix')} className="mt-1 text-[13px] text-primary outline-none hover:underline focus-visible:underline">
              {dimensions.length > TOP ? t('research.summary.allDimensions', { count: dimensions.length }) : t('research.summary.matrix')}
            </button>
          </Block>
        )}
      </div>
    </>
  );
}
