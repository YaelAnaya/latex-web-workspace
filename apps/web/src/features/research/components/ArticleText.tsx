import { CheckIcon, ChevronRightIcon, UndoIcon, XIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Button } from '@/components/ui/button';
import { plainText } from '@/features/bibliography/lib/format';
import { authorList } from '@/features/library/lib/reference';
import type { ResearchFinding } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { isPending, type ArticleRow } from '../lib/articles';
import { notesOf, pages, SECTIONS, type Note } from '../lib/notes';
import type { Folds } from '../use-folds';
import { useDecideInPlace, type Decide } from '../use-decide-in-place';
import type { Decisions } from '../use-decisions';
import { StatusMark } from './StatusMark';

/** The reading of an article (ADR-0018) as running text: its properties, the main idea, the parts that were written and the evidence. */
export function ArticleText({ article: a, titleId, decisions, folds }: { article: ArticleRow; titleId: string; decisions: Decisions; folds: Folds }) {
  const { t } = useTranslation();
  const { pane, decide } = useDecideInPlace(decisions, a.findings);
  const others = a.findings.filter((f) => f.kind === 'review' && f !== a.review);
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div ref={pane} className="mx-auto max-w-[43rem] px-8 pt-6 pb-16">
        <h2 id={titleId} className="text-[22px] leading-8 font-semibold text-balance break-words">
          {a.ref?.title ?? a.citekey}
        </h2>
        <Properties article={a} />
        <div className="mt-4 border-t border-border pt-6">
          {a.review ? <Statement finding={a.review} onDecide={decide} lead /> : <Nothing>{t('research.empty.review')}</Nothing>}
        </div>
        <Parts review={a.review} folds={folds} />
        <Evidence article={a} decisions={decisions} onDecide={decide} folds={folds} />
        {others.length > 0 && (
          <Part id="others" title={t('research.article.otherReviews')} folds={folds}>
            <div className="flex flex-col gap-8">
              {others.map((r) => (
                <div key={r.id}>
                  <Statement finding={r} onDecide={decide} />
                  {SECTIONS.map((name) => {
                    const notes = notesOf(r, name);
                    return (
                      notes.length > 0 && (
                        <div key={name} className="mt-3">
                          <h4 className="text-[12px] leading-5 text-muted-foreground">{t(`research.sections.${name}`)}</h4>
                          <Notes notes={notes} />
                        </div>
                      )
                    );
                  })}
                </div>
              ))}
            </div>
          </Part>
        )}
      </div>
    </div>
  );
}

/** What tells the article apart is in sight; the rest, one press away. */
function Properties({ article: a }: { article: ArticleRow }) {
  const { t, i18n } = useTranslation();
  const [more, setMore] = useState(false);
  const field = (name: string) => plainText(a.ref?.fields.find((f) => f.name.toLowerCase() === name)?.value ?? '');
  const present = (items: [string, string | number | null | undefined][]) => items.filter(([, value]) => value);
  const first = present([
    [t('research.columns.authors'), a.ref?.author && authorList(plainText(a.ref.author), i18n.language)],
    [t('research.columns.year'), a.ref?.year],
    [t('research.columns.read'), a.review?.coverage && t(`research.coverage.${a.review.coverage}`)],
  ]);
  const rest = present([
    [t('research.article.venue'), field('journal') || field('booktitle')],
    [t('research.article.pages'), field('pages').replace(/-{2,}/g, '–')],
    ['DOI', a.ref?.doi],
    [t('research.proposedBy'), [...new Set(a.findings.map((f) => f.clientLabel).filter(Boolean))].join(', ')],
  ]);
  return (
    <div className="mt-3 text-[13px] leading-5">
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1">
        {(more ? [...first, ...rest] : first).map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-pretty break-words tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {rest.length > 0 && (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="mt-1 -ml-1 inline-flex h-6 items-center gap-1 pr-1 text-[12px] text-muted-foreground hover:text-foreground">
          <Chevron open={more} className="size-3.5" />
          {more ? t('research.article.fewerFacts') : t('research.article.moreFacts', { count: rest.length })}
        </button>
      )}
    </div>
  );
}

const Chevron = ({ open, className }: { open: boolean; className?: string }) => (
  <ChevronRightIcon aria-hidden strokeWidth={1.5} className={cn('shrink-0 text-muted-foreground transition-[rotate] duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90', className)} />
);

/** A part of the text under its title, which folds it. */
function Part({ id, title, folds, action, children }: { id: string; title: string; folds: Folds; action?: ReactNode; children: ReactNode }) {
  const open = !folds.closed.has(id);
  return (
    <section aria-label={title} className="mt-6">
      <div className="flex min-h-7 items-center gap-3">
        <h3 className="mr-auto text-[16px] leading-7 font-semibold">
          {/* The arrow is in the margin: the title keeps the edge of the text. */}
          <button type="button" aria-expanded={open} onClick={() => folds.toggle(id)} className="relative -ml-6 flex items-center pl-6 text-left">
            <Chevron open={open} className="absolute left-1 size-4" />
            {title}
          </button>
        </h3>
        {open && action}
      </div>
      {open && <div className="mt-1">{children}</div>}
    </section>
  );
}

function Parts({ review, folds }: { review: ResearchFinding | undefined; folds: Folds }) {
  const { t } = useTranslation();
  return SECTIONS.map((name) => {
    const notes = notesOf(review, name);
    return (
      notes.length > 0 && (
        <Part key={name} id={name} title={t(`research.sections.${name}`)} folds={folds}>
          <Notes notes={notes} />
        </Part>
      )
    );
  });
}

const Nothing = ({ children }: { children: string }) => <p className="text-[14px] leading-6 text-muted-foreground">{children}</p>;

/** The notes of a part, one after the other with their page inside the text; the results that give a figure, as a table. */
function Notes({ notes }: { notes: readonly Note[] }) {
  if (notes.some((n) => n.measure)) return <Results notes={notes} />;
  return (
    <p className="text-[15px] leading-7 text-pretty break-words">
      {notes.map((n, i) => (
        <span key={n.id}>
          {i > 0 && ' '}
          {n.text}
          {n.locator && (
            <span title={n.locator} className="text-[12px] leading-none text-muted-foreground tabular-nums">
              {' '}
              ({pageText(n.locator)})
            </span>
          )}
        </span>
      ))}
    </p>
  );
}

/** "p. 10, 14", never cut after the "p."; the sections and tables of the locator are in its title. */
const pageText = (locator: string) => (pages(locator).length > 0 ? `p.\u00a0${pages(locator).join(', ')}` : locator);

/** The figures as a table. In a narrow panel the conditions go under the value. */
function Results({ notes }: { notes: readonly Note[] }) {
  const { t } = useTranslation();
  const conditions = notes.some((n) => n.measure?.context);
  const head = 'border-b border-border pb-2 text-left text-[12px] font-normal text-muted-foreground';
  const cell = 'border-b border-border py-2 pr-6 align-top text-pretty break-words';
  return (
    <table className="w-full table-fixed border-collapse text-[13px] leading-5">
      <thead>
        <tr>
          <th scope="col" className={cn(head, 'w-[32%]')}>{t('research.article.measure')}</th>
          <th scope="col" className={head}>{t('research.article.value')}</th>
          {conditions && <th scope="col" className={cn(head, 'hidden w-[28%] @[44rem]:table-cell')}>{t('research.article.conditions')}</th>}
          <th scope="col" className={cn(head, 'w-[4.5rem] text-right')}>{t('research.article.page')}</th>
        </tr>
      </thead>
      <tbody>
        {notes.map((n) => (
          <tr key={n.id}>
            {n.measure ? (
              <>
                <th scope="row" className={cn(cell, 'text-left font-normal')}>{n.measure.label}</th>
                <td className={cn(cell, 'font-medium')}>
                  {n.measure.value}
                  {n.measure.context && <span className="block text-[12px] font-normal text-muted-foreground @[44rem]:hidden">{n.measure.context}</span>}
                </td>
                {conditions && <td className={cn(cell, 'hidden text-muted-foreground @[44rem]:table-cell')}>{n.measure.context}</td>}
              </>
            ) : (
              <>
                <td colSpan={2} className={cn(cell)}>{n.text}</td>
                {conditions && <td className={cn(cell, 'hidden @[44rem]:table-cell')} />}
              </>
            )}
            <td title={n.locator || undefined} className="border-b border-border py-2 text-right align-top text-[12px] text-muted-foreground tabular-nums">
              {pageText(n.locator)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What is left to do with a finding: decide it or, once decided, take it back. */
function Actions({ finding: f, onDecide }: { finding: ResearchFinding; onDecide: Decide }) {
  const { t } = useTranslation();
  const name = f.statement.slice(0, 60);
  if (!isPending(f))
    return (
      <IconButton
        key="decided"
        data-finding={f.id}
        label={t('research.decide.reopenOf', { name })}
        onClick={(e) => onDecide(f, 'pending', e)}
        // Rarely needed: it shows with the pointer or the focus on the finding, and always on touch.
        className="-my-0.5 opacity-0 group-focus-within/finding:opacity-100 group-hover/finding:opacity-100 pointer-coarse:opacity-100"
      >
        <UndoIcon strokeWidth={1.5} />
      </IconButton>
    );
  return (
    <span className="-my-0.5 flex">
      <IconButton data-finding={f.id} label={t('research.decide.checkOf', { name })} onClick={(e) => onDecide(f, 'accepted', e)}>
        <CheckIcon strokeWidth={1.75} />
      </IconButton>
      <IconButton label={t('research.decide.rejectOf', { name })} onClick={(e) => onDecide(f, 'rejected', e)}>
        <XIcon strokeWidth={1.75} />
      </IconButton>
    </span>
  );
}

/** The text of a finding with its decision. Only what waits or was dismissed is marked: the rest is checked. */
function Statement({ finding: f, onDecide, lead = false }: { finding: ResearchFinding; onDecide: Decide; lead?: boolean }) {
  const { t } = useTranslation();
  const inferred = f.kind === 'interpretation' || f.kind === 'hypothesis';
  return (
    <div className="group/finding grid grid-cols-[minmax(0,1fr)_auto] gap-x-6">
      <p className={cn('text-pretty break-words', lead ? 'text-[16px] leading-7' : 'text-[15px] leading-6', f.status === 'rejected' && 'text-muted-foreground')}>
        {f.status !== 'accepted' && (
          <span className="mr-2 text-[13px]">
            <StatusMark status={f.status} compact={isPending(f)} />
          </span>
        )}
        {inferred && <span className="text-muted-foreground">{t(`research.kind.${f.kind}`)}: </span>}
        {f.statement}
      </p>
      <span className="-mr-1.5 flex justify-end">
        <Actions finding={f} onDecide={onDecide} />
      </span>
    </div>
  );
}

/** What the article says, with the words of the source, the dimension it speaks of and where it is. */
function Evidence({ article: a, decisions, onDecide, folds }: { article: ArticleRow; decisions: Decisions; onDecide: Decide; folds: Folds }) {
  const { t } = useTranslation();
  const waiting = a.evidence.filter(isPending);
  return (
    <Part
      id="evidence"
      title={t('research.evidence')}
      folds={folds}
      action={
        waiting.length > 1 ? (
          <Button size="sm" variant="outline" onClick={() => decisions.decide(waiting, 'accepted')}>
            {t('research.decide.checkAll', { count: waiting.length })}
          </Button>
        ) : (
          a.evidence.length > 0 &&
          a.evidence.every((f) => f.status === 'accepted') && (
            <span className="text-[13px]">
              <StatusMark status="accepted" />
            </span>
          )
        )
      }
    >
      {a.evidence.length === 0 ? (
        <Nothing>{t('research.empty.evidence')}</Nothing>
      ) : (
        <ul className="flex flex-col gap-5">
          {a.evidence.map((f) => (
            <li key={f.id}>
              <Statement finding={f} onDecide={onDecide} />
              {f.quote && <blockquote className="mt-1 border-l border-border pl-3 text-[13px] leading-5 text-pretty break-words text-muted-foreground">{f.quote}</blockquote>}
              <p className="mt-1 text-[12px] leading-5 text-muted-foreground tabular-nums">{[f.dimension, f.locator].filter(Boolean).join(' · ')}</p>
            </li>
          ))}
        </ul>
      )}
    </Part>
  );
}
