import { Link } from '@tanstack/react-router';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, UndoIcon, XIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import { Resizer } from '@/components/app/Resizer';
import { Button } from '@/components/ui/button';
import { useResearchSession } from '@/features/library/api';
import type { Reference, ResearchFinding, ResearchSession } from '@/lib/api-contract';
import { clamp } from '@/lib/clamp';
import { formatNumber } from '@/lib/format';
import { useElementSize } from '@/lib/use-element-size';
import { usePersistentState } from '@/lib/use-persistent-state';
import { cn } from '@/lib/utils';
import { gapBlock, isPending } from '../lib/articles';
import { useDecideInPlace, type Decide } from '../use-decide-in-place';
import type { Decisions } from '../use-decisions';
import { useFindingError } from '../use-finding-error';
import { StatusMark } from './StatusMark';

const DEFAULT_WIDTH = 480;
const MIN_WIDTH = 340;
/** What the table always keeps. */
const TABLE_WIDTH = 320;

/** The table and, beside it, what is open. The width is remembered; dragging it almost shut closes the pane. */
export function PaneSplit({ pane, onClose, children }: { pane: ReactNode; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const room = useElementSize(box).width;
  const [width, setWidth] = usePersistentState('research.detail', DEFAULT_WIDTH);
  const max = Math.max(MIN_WIDTH, (room || TABLE_WIDTH + DEFAULT_WIDTH) - TABLE_WIDTH);
  return (
    <div ref={box} className="flex min-h-0 flex-1">
      {children}
      {pane && (
        <>
          <Resizer
            orientation="vertical"
            label={t('research.pane.width')}
            sign={-1}
            value={Math.min(width, max)}
            min={MIN_WIDTH}
            max={max}
            defaultValue={DEFAULT_WIDTH}
            onChange={setWidth}
            collapseAt={260}
            onCollapse={() => {
              setWidth(DEFAULT_WIDTH);
              onClose();
            }}
          />
          <aside aria-label={t('research.detail')} style={{ width: clamp(width, 240, max) }} className="flex min-h-0 shrink-0 flex-col bg-background">
            {pane}
          </aside>
        </>
      )}
    </div>
  );
}

/** 32px, on the same line as the table header beside it. */
export function PaneHeader({ title, mono, ids, id, onOpen, onClose }: { title: string; mono?: boolean; ids?: readonly string[]; id?: string; onOpen?: (id: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const at = ids && id ? ids.indexOf(id) : -1;
  return (
    <header className="flex h-8 shrink-0 items-center border-b border-border pr-1 pl-4">
      <h2 title={title} className={cn('min-w-0 flex-1 truncate', mono ? 'font-mono text-[12px]' : 'text-[13px] font-medium')}>
        {title}
      </h2>
      {ids && onOpen && at >= 0 && (
        <>
          <span className="px-1 text-[12px] text-muted-foreground tabular-nums">{t('research.pane.position', { at: at + 1, total: ids.length })}</span>
          <IconButton label={t('research.pane.previous')} disabled={at === 0} onClick={() => onOpen(ids[at - 1]!)}>
            <ChevronUpIcon strokeWidth={1.5} />
          </IconButton>
          <IconButton label={t('research.pane.next')} disabled={at === ids.length - 1} onClick={() => onOpen(ids[at + 1]!)}>
            <ChevronDownIcon strokeWidth={1.5} />
          </IconButton>
        </>
      )}
      <IconButton label={t('research.pane.close')} onClick={onClose}>
        <XIcon strokeWidth={1.5} />
      </IconButton>
    </header>
  );
}

/** What was just decided, with the way back, or why it was not saved. The region is always there, so that it is announced. */
export function DecisionLine({ decisions }: { decisions: Decisions }) {
  const { t } = useTranslation();
  const errorMessage = useFindingError();
  const { last, error, undo } = decisions;
  return (
    <div className={cn('flex shrink-0 items-center gap-2 bg-surface px-4 text-[12px]', (last || error) && 'min-h-8 border-t border-border')}>
      {error != null && (
        <p role="alert" className="flex-1 py-1 text-pretty text-error">
          {errorMessage(error)}
        </p>
      )}
      <span role="status" className="min-w-0 flex-1 truncate text-muted-foreground">
        {last && !error && t(`research.decide.done.${last.status}`, { count: last.count })}
      </span>
      {last && !error && (
        <button type="button" onClick={undo} className="inline-flex h-7 items-center gap-1.5 px-2 text-foreground outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
          <UndoIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
          {t('research.decide.undo')}
        </button>
      )}
    </div>
  );
}

const Prose = ({ children }: { children: string }) => <p className="max-w-[70ch] text-[13px] leading-5 text-pretty break-words whitespace-pre-wrap">{children}</p>;

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
  <section>
    <h3 className="mb-1 text-[12px] text-muted-foreground">{label}</h3>
    {children}
  </section>
);

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] leading-5">
      {items.map(([label, value]) =>
        value ? (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

const ReadPdf = ({ reference }: { reference: Reference | undefined }) => {
  const { t } = useTranslation();
  if (!reference?.file) return null;
  return (
    <Link to="/library/$referenceId/read" params={{ referenceId: reference.id }} target="_blank" className="text-[13px] text-primary hover:underline focus-visible:underline">
      {t('research.pane.readPdf')}
    </Link>
  );
};

/** A finding decided where it is read. */
function InlineFinding({ finding: f, onDecide }: { finding: ResearchFinding; onDecide: Decide }) {
  const { t } = useTranslation();
  const name = f.statement.slice(0, 60);
  const pending = isPending(f);
  return (
    <li className="flex items-start gap-3 py-2.5">
      <span className="pt-0.5">
        <StatusMark status={f.status} compact />
      </span>
      <div className={cn('min-w-0 flex-1 text-[13px] leading-5', f.status === 'rejected' && 'text-muted-foreground')}>
        <p className="max-w-[70ch] text-pretty break-words">{f.statement}</p>
        {f.quote && <blockquote className="mt-1 max-w-[70ch] border-l-2 border-border pl-2.5 text-[12px] text-pretty break-words text-muted-foreground">{f.quote}</blockquote>}
        {f.kind !== 'review' && <p className="mt-1 text-[12px] text-muted-foreground">{[t(`research.kind.${f.kind}`), f.locator].filter(Boolean).join(' · ')}</p>}
      </div>
      <span className="flex shrink-0 items-center gap-1">
        <IconButton key={f.status} data-finding={f.id} label={t(pending ? 'research.decide.checkOf' : 'research.decide.reopenOf', { name })} onClick={(e) => onDecide(f, pending ? 'accepted' : 'pending', e)}>
          {pending ? <CheckIcon strokeWidth={1.75} /> : <UndoIcon strokeWidth={1.5} />}
        </IconButton>
        {pending && (
          <IconButton label={t('research.decide.rejectOf', { name })} onClick={(e) => onDecide(f, 'rejected', e)}>
            <XIcon strokeWidth={1.75} />
          </IconButton>
        )}
      </span>
    </li>
  );
}

interface PaneProps {
  decisions: Decisions;
  /** The list beside it, in its order: previous and next walk it. */
  ids: readonly string[];
  onOpen: (id: string) => void;
  onClose: () => void;
}

/** One finding of the matrix, or a gap with the evidence it rests on. Deciding opens the next one that waits. */
export function FindingPane({ finding: f, all, references, decisions, ids, onOpen, onClose }: PaneProps & { finding: ResearchFinding; all: readonly ResearchFinding[]; references: readonly Reference[] }) {
  const { t } = useTranslation();
  const evidence = f.evidenceIds.flatMap((id) => all.find((x) => x.id === id) ?? []);
  const { pane, decide } = useDecideInPlace(decisions, evidence);
  const reference = references.find((r) => r.id === f.referenceId);
  const gap = f.kind === 'gap';
  const block = gap && isPending(f) ? gapBlock(f, all) : null;
  const act = (status: ResearchFinding['status']) => {
    decisions.decide([f], status);
    if (status === 'pending') return;
    const at = ids.indexOf(f.id);
    const next = [...ids.slice(at + 1), ...ids.slice(0, Math.max(0, at))].find((id) => all.some((x) => x.id === id && isPending(x)));
    if (next) onOpen(next);
  };
  return (
    <>
      <PaneHeader title={f.citekey ?? t(`research.kind.${f.kind}`)} mono={!!f.citekey} ids={ids} id={f.id} onOpen={onOpen} onClose={onClose} />
      {/* Above the text and always in the same place: deciding a list is pressing the same button. */}
      <div className="shrink-0 border-b border-border bg-surface px-4 py-2">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="flex-1 text-[13px]">
            <StatusMark status={f.status} />
          </span>
          {isPending(f) ? (
            <>
              <Button size="sm" variant="outline" onClick={() => act('rejected')}>
                {t('research.decide.reject')}
              </Button>
              <Button size="sm" disabled={block !== null} onClick={() => act('accepted')}>
                {t(gap ? 'research.decide.accept' : 'research.decide.check')}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => act('pending')}>
              {t('research.decide.reopen')}
            </Button>
          )}
        </div>
        {block && <p className="mt-1.5 text-[12px] text-pretty text-muted-foreground">{t(`research.errors.${block}`)}</p>}
      </div>
      <div key={f.id} ref={pane} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-4 pb-6">
        <p className="text-[15px] leading-6 font-medium text-pretty break-words">{f.statement}</p>
        {f.quote && (
          <Labelled label={[t('research.pane.quote'), f.locator].filter(Boolean).join(' · ')}>
            <blockquote className="border-l-2 border-border pl-3 text-[13px] leading-5 text-pretty break-words">{f.quote}</blockquote>
          </Labelled>
        )}
        {gap && (
          <>
            <Labelled label={t('research.counterSearch')}>
              <Prose>{f.counterSearch || t('research.noCounterSearch')}</Prose>
            </Labelled>
            <Labelled label={t('research.restsOn')}>
              {evidence.length === 0 ? (
                <Prose>{t('research.noEvidence')}</Prose>
              ) : (
                <ul className="divide-y divide-border">
                  {evidence.map((e) => (
                    <InlineFinding key={e.id} finding={e} onDecide={decide} />
                  ))}
                </ul>
              )}
            </Labelled>
          </>
        )}
        <Facts
          items={[
            [t('research.pane.kind'), t(`research.kind.${f.kind}`)],
            [t('research.pane.dimension'), f.dimension],
            [
              t('research.pane.article'),
              f.referenceId && (
                <button type="button" onClick={() => onOpen(f.referenceId!)} className="text-left text-pretty text-primary hover:underline focus-visible:underline">
                  {reference?.title ?? f.citekey}
                </button>
              ),
            ],
            [t('research.pane.where'), !f.quote && f.locator],
            [t('research.proposedBy'), f.clientLabel],
          ]}
        />
        <ReadPdf reference={reference} />
      </div>
    </>
  );
}

/** What was searched, with the queries as they were run (ADR-0013). */
export function SessionPane({ projectId, session, ids, onOpen, onClose }: Omit<PaneProps, 'decisions'> & { projectId: string; session: ResearchSession }) {
  const { t, i18n } = useTranslation();
  const detail = useResearchSession(projectId, session.id);
  const s = detail.data ?? session;
  const number = (n: number) => formatNumber(n, i18n.language);
  return (
    <>
      <PaneHeader title={t('research.columns.search')} ids={ids} id={session.id} onOpen={onOpen} onClose={onClose} />
      <div key={session.id} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-4 pb-6">
        <p className="text-[15px] leading-6 font-medium text-pretty break-words">{s.name}</p>
        {s.objective && (
          <Labelled label={t('research.pane.objective')}>
            <Prose>{s.objective}</Prose>
          </Labelled>
        )}
        <Facts
          items={[
            [t('research.columns.status'), t(`views.library.proposals.session.status.${s.status}`)],
            [t('research.columns.databases'), s.databases.join(', ')],
            [t('research.pane.years'), (s.yearFrom || s.yearTo) && `${s.yearFrom ?? '…'}–${s.yearTo ?? '…'}`],
            [t('research.columns.examined'), number(s.counts.examined)],
            [t('research.pane.candidates'), number(s.counts.candidates)],
            [t('research.columns.accepted'), number(s.counts.accepted)],
          ]}
        />
        {(['inclusion', 'exclusion', 'notes'] as const).map((name) => {
          const text = { inclusion: s.inclusionCriteria, exclusion: s.exclusionCriteria, notes: s.notes }[name];
          return text ? (
            <Labelled key={name} label={t(`research.pane.${name}`)}>
              <Prose>{text}</Prose>
            </Labelled>
          ) : null;
        })}
        {detail.isError && !detail.data ? (
          <ErrorState title={t('research.loadFailed')} error={detail.error} onRetry={() => void detail.refetch()} />
        ) : !detail.data ? (
          <LoadingState />
        ) : (
          <Labelled label={t('views.library.proposals.session.queries', { count: detail.data.queries.length })}>
            <ol className="divide-y divide-border">
              {detail.data.queries.map((q) => (
                <li key={q.id} className="py-2">
                  <code className="block font-mono text-[12px] leading-5 break-words">{q.query}</code>
                  <p className="mt-0.5 text-[12px] text-pretty text-muted-foreground tabular-nums">
                    {[q.database, q.filters, q.platformTotal != null && t('research.pane.results', { total: number(q.platformTotal) }), t('views.library.proposals.session.examined', { count: q.examined, total: number(q.examined) }), q.note].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ol>
          </Labelled>
        )}
      </div>
    </>
  );
}
