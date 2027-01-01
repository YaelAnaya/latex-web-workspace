import { CheckIcon, DownloadIcon, QuoteIcon, UndoIcon, XIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { PopoverSurface } from '@/components/app/PopoverSurface';
import { LoadingState } from '@/components/app/QueryState';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import '@/features/bibliography/scroll-fade.css';
import { fold } from '@/features/shell/command/commands';
import type { ResearchFinding } from '@/lib/api-contract';
import { usePersistentState } from '@/lib/use-persistent-state';
import { cn } from '@/lib/utils';
import { isPending } from '../lib/articles';
import { compareLines, MAX_ARTICLES, moveEdge, rankDimensions, relatedArticles, toParts } from '../lib/compare';
import { buildMatrix, matrixCsv, matrixMarkdown, type MatrixRow } from '../lib/findings';
import { Corner, Edge, type Size } from './CellHandles';
import { FindingPane } from './Panes';
import type { ViewProps } from './ResearchViews';
import { StatusMark } from './StatusMark';

/** The first column and the first row, which have no article and no dimension. */
const LABEL = 'label';
const HEAD = 'head';
const LABEL_WEIGHT = 0.65;
const MIN_COLUMN = 120;
const MIN_ROW = 28;
const MAX_ROW = 2000;
const CELL = 'relative border-r border-b border-border p-0 text-left align-top font-normal';
/** Off, on and under the pointer are three different looks. */
const TOGGLE = 'text-[13px] font-normal text-muted-foreground hover:bg-transparent dark:hover:bg-transparent aria-pressed:bg-muted aria-pressed:text-foreground aria-pressed:hover:bg-muted dark:aria-pressed:hover:bg-muted';

function save(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type DecideOne = (finding: ResearchFinding, status: ResearchFinding['status'], event: MouseEvent) => void;

/** One evidence. At rest, its text, its status and its page; the actions come with the pointer, the focus or a tap on the status. */
function Evidence({ finding: f, decide, quotes }: { finding: ResearchFinding; decide: DecideOne; quotes: boolean }) {
  const { t } = useTranslation();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [open, setOpen] = useState(false);
  const pending = isPending(f);
  const name = f.statement.slice(0, 60);
  const active = hover || focus || pinned;
  return (
    <div
      data-evidence
      className="min-w-0"
      // Not onPointerEnter: React leaves it out when what was under the pointer has just been dismissed.
      onPointerOver={(e) => {
        if (e.pointerType !== 'touch') setHover(true);
      }}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        setFocus(false);
        setPinned(false);
      }}
    >
      {/* The sign stays with its figure. */}
      <p className="text-[12px] leading-4 text-pretty break-words">{f.statement.replace(/(\d) %/g, '$1\u00a0%')}</p>
      <div className="relative flex min-h-5 items-start gap-1.5 pt-0.5 text-[11px] leading-4 text-muted-foreground">
        <button
          type="button"
          data-finding={f.id}
          aria-expanded={active}
          aria-label={t('research.compare.actions', { status: t(`research.mark.${f.status}`), name })}
          onClick={() => setPinned(!pinned)}
          className="relative mt-px flex shrink-0 outline-none after:absolute after:-inset-[5px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          <StatusMark status={f.status} compact />
        </button>
        <span className="min-w-0 break-words tabular-nums">{[f.kind !== 'source' && t(`research.kind.${f.kind}`), f.locator].filter(Boolean).join(', ')}</span>
        {/* Over the line, not in it: showing them moves nothing. */}
        {active && (
          <span data-actions className="absolute right-0 -bottom-0.5 z-[1] flex bg-background before:absolute before:inset-y-0 before:right-full before:w-4 before:bg-linear-to-r before:from-transparent before:to-background">
            {f.quote && !quotes && (
              <IconButton size="icon-xs" aria-pressed={open} label={t('research.compare.quoteOf', { name })} onClick={() => setOpen(!open)}>
                <QuoteIcon strokeWidth={1.5} />
              </IconButton>
            )}
            {pending && (
              <IconButton size="icon-xs" label={t('research.decide.rejectOf', { name })} onClick={(e) => decide(f, 'rejected', e)}>
                <XIcon strokeWidth={1.5} />
              </IconButton>
            )}
            <IconButton key="decide" size="icon-xs" label={t(pending ? 'research.decide.checkOf' : 'research.decide.reopenOf', { name })} onClick={(e) => decide(f, pending ? 'accepted' : 'pending', e)}>
              {pending ? <CheckIcon strokeWidth={1.5} /> : <UndoIcon strokeWidth={1.5} />}
            </IconButton>
          </span>
        )}
      </div>
      {f.quote && (quotes || open) && <blockquote className="pl-5 text-[11px] leading-4 text-pretty break-words text-muted-foreground">“{f.quote}”</blockquote>}
    </div>
  );
}

interface PickerProps {
  rows: readonly MatrixRow[];
  total: number;
  titles: ReadonlyMap<string, string>;
  ids: readonly string[];
  onToggle: (id: string) => void;
}

function ArticlePicker({ rows, total, titles, ids, onToggle }: PickerProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const q = fold(query.trim());
  const list = rows.filter((r) => !q || fold(`${r.citekey} ${titles.get(r.referenceId) ?? ''}`).includes(q));
  return (
    <Popover.Root onOpenChange={() => setQuery('')}>
      <Popover.Trigger asChild>
        <Button size="sm" variant="outline" className="text-[13px]">{t('research.compare.choose')}</Button>
      </Popover.Trigger>
      <PopoverSurface label={t('research.compare.choose')} align="end" className="w-[min(480px,90vw)]">
        <input
          type="search"
          aria-label={t('research.compare.find')}
          placeholder={t('research.compare.find')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-9 w-full border-b border-border bg-transparent px-3 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:border-ring"
        />
        {/* Fixed: filtering does not move the popover. */}
        <div className="h-[min(420px,50vh)] overflow-y-auto overscroll-contain py-1">
          {list.map((r) => {
            const on = ids.includes(r.referenceId);
            return (
              <label key={r.referenceId} className="flex min-h-10 items-center gap-2.5 px-3 py-1 text-[13px] hover:bg-muted has-disabled:text-muted-foreground">
                <Checkbox checked={on} disabled={!on && ids.length >= MAX_ARTICLES} onCheckedChange={() => onToggle(r.referenceId)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{titles.get(r.referenceId) ?? r.citekey}</span>
                  <span className="block truncate font-mono text-[12px] text-muted-foreground">{r.citekey}</span>
                </span>
                <span className="text-[12px] text-muted-foreground tabular-nums">{t('research.compare.dimensions', { shown: r.cells.size, count: total })}</span>
              </label>
            );
          })}
          {list.length === 0 && <p className="px-3 py-2 text-[13px] text-muted-foreground">{t('research.noMatch', { query: query.trim() })}</p>}
        </div>
        <p aria-live="polite" className="border-t border-border px-3 py-2 text-[12px] text-muted-foreground tabular-nums">{t('research.compare.chosen', { count: ids.length, max: MAX_ARTICLES })}</p>
      </PopoverSurface>
    </Popover.Root>
  );
}

/** The articles side by side: a column each, a line per dimension and every evidence in full. Any cell can be sized. */
export function MatrixView({ projectId, findings, references, loading, decisions, open, onOpen, frame }: ViewProps) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const matrix = useMemo(() => buildMatrix(findings), [findings]);
  const titles = useMemo(() => new Map(references.map((r) => [r.id, r.title ?? r.citekey])), [references]);
  const { rows } = matrix;

  const [stored, store] = usePersistentState<string[] | null>(`research.matrix.articles.${projectId}`, null);
  const [widths, setWidths] = usePersistentState<Record<string, number>>('research.matrix.widths', {});
  const [heights, setHeights] = usePersistentState<Record<string, number>>(`research.matrix.heights.${projectId}`, {});
  const [sharedOnly, setSharedOnly] = useState(false);
  const [quotes, setQuotes] = useState(false);

  // Taken once: a decision must not bring other articles, nor take away the column of one left without evidence.
  const [start, setStart] = useState<{ ids: string[]; rows: ReadonlyMap<string, MatrixRow> } | null>(null);
  if (!start && !loading && rows.length > 0) setStart({ ids: relatedArticles(rows), rows: new Map(rows.map((r) => [r.referenceId, { ...r, cells: new Map() }])) });
  const chosen = (stored ?? start?.ids ?? []).flatMap((id) => rows.find((r) => r.referenceId === id) ?? start?.rows.get(id) ?? []).slice(0, MAX_ARTICLES);
  const ids = chosen.map((r) => r.referenceId);
  const toggle = (id: string) => store(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id].slice(0, MAX_ARTICLES));

  // Among the equally shared, first what the whole project speaks about most.
  const live = rankDimensions(chosen, [...rankDimensions(rows, matrix.dimensions).keys()]);
  const key = ids.join();
  const [order, setOrder] = useState<{ key: string; ranked: ReadonlyMap<string, number> }>({ key: '', ranked: new Map() });
  if (order.key !== key) setOrder({ key, ranked: live });
  const all = compareLines(order.ranked, live);
  const lines = all.filter((d) => d.articles > (sharedOnly ? 1 : 0));
  const silent = matrix.dimensions.filter((name) => !all.some((d) => d.name === name));

  /* ---------- sizes ---------- */

  const columns = [LABEL, ...ids];
  const parts = toParts(columns.map((id) => widths[id] ?? (id === LABEL ? LABEL_WEIGHT : 1)));
  const room = () => box.current!.querySelector('table')!.clientWidth;
  const measure = (column: number) => (el: HTMLElement): Size => ({ w: parts[column]! * room(), h: (el.closest('tr')?.clientHeight ?? 1) - 1 });
  const setWidth = (column: number, px: number) => {
    const next = moveEdge(parts, column, px / room(), MIN_COLUMN / room());
    // In the scale of an article as wide as it starts, so that one chosen later fits among them.
    const scale = columns.length - 1 + LABEL_WEIGHT;
    setWidths({ ...widths, ...Object.fromEntries(columns.map((id, i) => [id, next[i]! * scale])) });
  };
  const resetWidths = () => setWidths(Object.fromEntries(Object.entries(widths).filter(([id]) => !columns.includes(id))));
  const setHeight = (row: string, px: number) => setHeights({ ...heights, [row]: Math.round(Math.min(MAX_ROW, Math.max(MIN_ROW, px))) });
  const resetHeight = (row: string) => setHeights(Object.fromEntries(Object.entries(heights).filter(([k]) => k !== row)));

  /** The edges of one cell. In the first column they have a name: those are the ones the keyboard reaches. */
  const edges = (row: string, column: number) => {
    const last = column === columns.length - 1;
    return (
      <>
        <Edge
          orientation="horizontal"
          {...(column === 0 && {
            label: row === HEAD ? t('research.compare.headHeight') : t('research.compare.height', { name: row }),
            value: heights[row] ?? 0,
            max: MAX_ROW,
            valueText: heights[row] ? `${heights[row]} px` : t('research.compare.fit'),
          })}
          measure={measure(column)}
          onSize={({ h }) => setHeight(row, h)}
          onReset={() => resetHeight(row)}
          className="bottom-0 z-[3] h-1.5"
        />
        {/* The fixed cells cover the long edge of their column, so they carry their own. */}
        {!last && (row === HEAD || column === 0) && <Edge orientation="vertical" measure={measure(column)} onSize={({ w }) => setWidth(column, w)} onReset={resetWidths} className="right-0 z-[3] w-1.5" />}
        <Corner
          measure={measure(column)}
          onSize={({ w, h }) => {
            if (!last) setWidth(column, w);
            setHeight(row, h);
          }}
          onReset={() => {
            resetWidths();
            resetHeight(row);
          }}
        />
      </>
    );
  };
  const body = (row: string, children: ReactNode) => (
    <div style={{ height: heights[row] }} className={cn('px-2 py-1.5', heights[row] && 'scroll-fade-y overflow-y-auto')}>
      {children}
    </div>
  );

  /* ---------- decisions and export ---------- */

  const decide: DecideOne = (f, status, event) => {
    // A dismissed evidence leaves the table: the keyboard goes on from the next one.
    if (status === 'rejected' && event.detail === 0) {
      const marks = [...(box.current?.querySelectorAll<HTMLElement>('[data-finding]') ?? [])];
      const at = marks.findIndex((m) => m.dataset.finding === f.id);
      const next = marks[at + 1] ?? marks[at - 1];
      requestAnimationFrame(() => next?.focus());
    }
    decisions.decide([f], status);
  };
  // The file says, cell by cell, what nobody has checked and what the source does not say.
  const describe = (f: ResearchFinding) => {
    const notes = [f.locator, f.kind !== 'source' && t(`research.kind.${f.kind}`), isPending(f) && t('research.status.pending')].filter(Boolean);
    return notes.length > 0 ? `${f.statement} (${notes.join(', ')})` : f.statement;
  };

  // An address can still open one finding beside the table; previous and next go down its dimension.
  const current = findings.find((f) => f.id === open);
  const dimension = current && matrix.dimensions.find((d) => d.toLowerCase() === current.dimension.toLowerCase());
  const column = dimension ? rows.flatMap((r) => (r.cells.get(dimension) ?? []).map((f) => f.id)) : [];

  const note = (text: string) => <p className="p-3 text-[13px] text-pretty text-muted-foreground">{text}</p>;
  const table = (
    <>
      <div className="relative" style={{ minWidth: 96 + ids.length * 152 }}>
        <table aria-label={t('research.views.matrix')} className="w-full table-fixed border-separate border-spacing-0">
          <colgroup>
            {parts.map((p, i) => (
              <col key={columns[i]} style={{ width: `${p * 100}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <td className={cn(CELL, 'sticky top-0 left-0 z-[8] bg-background')}>{edges(HEAD, 0)}</td>
              {chosen.map((r, i) => {
                const title = titles.get(r.referenceId) ?? r.citekey;
                return (
                  <th key={r.referenceId} scope="col" className={cn(CELL, 'group/head sticky top-0 z-[7] bg-background')}>
                    {body(
                      HEAD,
                      <>
                        <button type="button" title={title} onClick={() => onOpen(r.referenceId)} className="block w-full text-left hover:underline">
                          <span className={cn('text-[12px] leading-4 font-medium text-pretty', heights[HEAD] ? 'block' : 'line-clamp-3')}>{title}</span>
                        </button>
                        <span className="block truncate pr-6 font-mono text-[11px] leading-4 text-muted-foreground" title={r.citekey}>
                          {r.citekey}
                        </span>
                      </>,
                    )}
                    <IconButton
                      size="icon-xs"
                      label={t('research.compare.remove', { name: r.citekey })}
                      onClick={() => toggle(r.referenceId)}
                      className="absolute right-2 bottom-1 bg-background opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                    >
                      <XIcon strokeWidth={1.5} />
                    </IconButton>
                    {edges(HEAD, i + 1)}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {lines.map((d) => (
              <tr key={d.name}>
                <th scope="row" className={cn(CELL, 'sticky left-0 z-[6] bg-background')}>
                  <div className="py-1.5 pr-2 pl-3 text-[12px] leading-4 font-medium break-words">{d.name}</div>
                  {edges(d.name, 0)}
                </th>
                {chosen.map((r, i) => {
                  const items = r.cells.get(d.name) ?? [];
                  return (
                    <td key={r.referenceId} className={CELL}>
                      {body(
                        d.name,
                        items.length > 0 ? (
                          <div className="flex flex-col gap-2">
                            {items.map((f) => (
                              <Evidence key={f.id} finding={f} decide={decide} quotes={quotes} />
                            ))}
                          </div>
                        ) : (
                          <span className="text-[12px] leading-4 text-muted-foreground">
                            <span aria-hidden>–</span>
                            <span className="sr-only">{t('research.compare.none')}</span>
                          </span>
                        ),
                      )}
                      {edges(d.name, i + 1)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {parts.slice(0, -1).map((part, i) => (
          <Edge
            key={columns[i]}
            orientation="vertical"
            label={i === 0 ? t('research.compare.labelWidth') : t('research.compare.width', { name: chosen[i - 1]!.citekey })}
            value={part * 100}
            measure={measure(i)}
            onSize={({ w }) => setWidth(i, w)}
            onReset={resetWidths}
            className="z-[4] w-2 -translate-x-1/2"
            style={{ left: `${parts.slice(0, i + 1).reduce((a, b) => a + b, 0) * 100}%` }}
          />
        ))}
      </div>
      {lines.length === 0 && note(t('research.compare.nothingShared'))}
      {silent.length > 0 && <p className="px-3 py-2 text-[12px] text-pretty text-muted-foreground">{t('research.compare.silent', { names: silent.join(', ') })}</p>}
    </>
  );
  const ready = !loading && start !== null;

  return frame({
    // There from the start, so that they do not push the header when the evidence arrives.
    actions: (loading || rows.length > 0) && (
      <>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => save(matrixCsv(matrix, describe, t('research.reference')), 'matrix.csv', 'text/csv;charset=utf-8')}>
          <DownloadIcon data-icon="inline-start" />
          CSV
        </Button>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => save(matrixMarkdown(matrix, describe, t('research.reference')), 'matrix.md', 'text/markdown;charset=utf-8')}>
          <DownloadIcon data-icon="inline-start" />
          Markdown
        </Button>
      </>
    ),
    controls: ready && (
      <>
        <Button size="sm" variant="ghost" aria-pressed={sharedOnly} className={TOGGLE} onClick={() => setSharedOnly(!sharedOnly)}>{t('research.compare.sharedOnly')}</Button>
        <Button size="sm" variant="ghost" aria-pressed={quotes} className={TOGGLE} onClick={() => setQuotes(!quotes)}>{t('research.compare.quotes')}</Button>
        <ArticlePicker rows={rows} total={matrix.dimensions.length} titles={titles} ids={ids} onToggle={toggle} />
      </>
    ),
    table: (
      <div ref={box} className="h-full overflow-auto [scrollbar-gutter:stable]">
        {loading ? <LoadingState /> : !ready ? note(t('research.empty.matrix')) : ids.length === 0 ? note(t('research.compare.pick')) : table}
      </div>
    ),
    pane: current && <FindingPane finding={current} all={findings} references={references} decisions={decisions} ids={column} onOpen={onOpen} onClose={() => onOpen(undefined)} />,
    articleIds: ids,
  });
}
