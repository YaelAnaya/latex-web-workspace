import { CheckIcon, DownloadIcon, FolderOpenIcon, ListFilterIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable, DataTableFooter, type DataColumn, type DataTableEmpty } from '@/components/app/DataTable';
import { ActionsDropdown } from '@/components/app/menu/ActionMenu';
import type { MenuEntry } from '@/components/app/menu/menu-entries';
import { PopoverSurface } from '@/components/app/PopoverSurface';
import { usePagination } from '@/components/app/use-pagination';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { formatAuthors } from '@/features/bibliography/lib/format';
import { fold } from '@/features/shell/command/commands';
import { FilterInput, SelectionBar, toolbarButton, type SortState } from '@/features/shell/ViewHeader';
import type { Reference, ResearchFinding, ResearchSession } from '@/lib/api-contract';
import { formatDateTime, formatNumber, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { articleRows, gapBlock, isPending, type ArticleRow } from '../lib/articles';
import { buildMatrix, matrixCsv, matrixMarkdown, type MatrixRow } from '../lib/findings';
import type { Decisions } from '../use-decisions';
import { FindingPane, SessionPane } from './Panes';
import { StatusMark } from './StatusMark';

/** What every view of the research gets from the page. */
export interface ViewProps {
  projectId: string;
  findings: readonly ResearchFinding[];
  sessions: readonly ResearchSession[];
  references: readonly Reference[];
  loading: boolean;
  decisions: Decisions;
  open: string | undefined;
  onOpen: (id: string | undefined) => void;
  /** The menu of views, first in the toolbar. */
  menu: ReactNode;
  frame: (parts: { toolbar: ReactNode; selecting?: boolean; actions?: ReactNode; table: ReactNode; pane?: ReactNode; /** The articles of the table, in its order. */ articleIds?: readonly string[]; footer: ReactNode }) => ReactNode;
}

const CONTROL = 'inline-flex h-7 shrink-0 items-center gap-1.5 border border-border bg-background px-2 text-[13px] outline-none hover:bg-muted focus-visible:border-ring data-[state=open]:bg-muted';
const NONE = <span className="text-muted-foreground">—</span>;
const NO_SELECTION: ReadonlySet<string> = new Set();
const menuButton = cn(toolbarButton, 'size-8 justify-center px-0');

/** Rows of a view: search, sort and page, on data already in memory. */
function useRows<T, K extends string>(all: readonly T[], text: (row: T) => (string | null | undefined)[], value: Record<K, (row: T) => string | number>, start: { query: string; sort: SortState<K> }) {
  const [query, setQuery] = useState(start.query);
  const [sort, setSort] = useState(start.sort);
  const q = fold(query.trim());
  const by = value[sort.key];
  const rows = all
    .filter((r) => !q || fold(text(r).filter(Boolean).join(' ')).includes(q))
    .sort((a, b) => {
      const [x, y] = [by(a), by(b)];
      const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return sort.dir === 'asc' ? order : -order;
    });
  return { query, setQuery, sort, setSort, rows, ...usePagination(rows) };
}

function useEmpty(query: string, title: string): DataTableEmpty {
  const { t } = useTranslation();
  return { title: query.trim() ? t('research.noMatch', { query: query.trim() }) : title, ghost: false };
}

/* ---------- articles ---------- */

type ArticleSort = 'key' | 'title' | 'authors' | 'year' | 'evidence' | 'pending';
const ARTICLE_VALUE: Record<ArticleSort, (a: ArticleRow) => string | number> = {
  key: (a) => a.citekey,
  title: (a) => a.ref?.title ?? '',
  authors: (a) => a.ref?.author ?? '',
  year: (a) => a.ref?.year ?? '',
  evidence: (a) => a.evidence.length,
  pending: (a) => a.pending,
};

export function ArticlesView({ view, findings, references, loading, decisions, open, onOpen, menu, frame }: ViewProps & { view: 'articles' | 'pending' | 'partial' }) {
  const { t } = useTranslation();
  const [picked, setSelection] = useState(NO_SELECTION);
  const all = useMemo(() => articleRows(findings, references), [findings, references]);
  const kept = all.filter((a) => view === 'articles' || (view === 'pending' ? a.pending > 0 : a.review?.coverage !== 'full_text'));
  const list = useRows<ArticleRow, ArticleSort>(kept, (a) => [a.citekey, a.ref?.title, a.ref?.author, ...a.findings.flatMap((f) => [f.statement, f.dimension])], ARTICLE_VALUE, { query: '', sort: { key: 'key', dir: 'asc' } });
  const selected = list.rows.filter((a) => picked.has(a.id));
  const waiting = selected.flatMap((a) => a.findings.filter(isPending));
  const columns: DataColumn<ArticleRow>[] = [
    { id: 'key', header: t('research.columns.key'), size: 176, minSize: 96, sortable: true, yields: 7, cell: (a) => <span className="font-mono text-[12px]" title={a.citekey}>{a.citekey}</span> },
    { id: 'title', header: t('research.columns.article'), size: 200, fill: true, sortable: true, cell: (a) => <span title={a.ref?.title ?? undefined}>{a.ref?.title ?? a.citekey}</span> },
    { id: 'authors', header: t('research.columns.authors'), size: 144, minSize: 88, sortable: true, yields: 1, cell: (a) => (a.ref?.author ? <span title={a.ref.author}>{formatAuthors(a.ref.author)}</span> : NONE) },
    { id: 'year', header: t('research.columns.year'), size: 72, minSize: 64, align: 'right', sortable: true, yields: 2, cell: (a) => (a.ref?.year ? <span className="tabular-nums">{a.ref.year}</span> : NONE) },
    { id: 'read', header: t('research.columns.read'), size: 136, minSize: 88, yields: 4, cell: (a) => (a.review?.coverage ? t(`research.coverage.${a.review.coverage}`) : NONE) },
    { id: 'dimensions', header: t('research.columns.dimensions'), size: 176, minSize: 96, yields: 3, cell: (a) => (a.dimensions.length > 0 ? <span className="text-muted-foreground" title={a.dimensions.join(', ')}>{a.dimensions.join(', ')}</span> : NONE) },
    { id: 'evidence', header: t('research.columns.evidence'), size: 104, minSize: 80, align: 'right', sortable: true, yields: 5, cell: (a) => <span className="tabular-nums">{a.evidence.length}</span> },
    { id: 'pending', header: t('research.columns.pending'), size: 112, minSize: 88, align: 'right', sortable: true, yields: 6, cell: (a) => (a.pending > 0 ? <span className="text-warning tabular-nums">{a.pending}</span> : <StatusMark status="accepted" compact />) },
  ];
  const actions = (a: ArticleRow): MenuEntry[] => [
    { type: 'item', id: 'open', label: t('research.open'), icon: FolderOpenIcon, onSelect: () => onOpen(a.id) },
    { type: 'item', id: 'check', label: t('research.decide.checkAll', { count: a.pending }), icon: CheckIcon, disabled: a.pending === 0, onSelect: () => decisions.decide(a.findings.filter(isPending), 'accepted') },
  ];
  const empty = useEmpty(list.query, t(`research.empty.${view}`));
  return frame({
    selecting: selected.length > 0,
    toolbar:
      selected.length > 0 ? (
        <SelectionBar count={selected.length} onClear={() => setSelection(NO_SELECTION)}>
          <button
            type="button"
            disabled={waiting.length === 0}
            className={toolbarButton}
            onClick={() => {
              decisions.decide(waiting, 'accepted');
              setSelection(NO_SELECTION);
            }}
          >
            <CheckIcon aria-hidden strokeWidth={1.5} className="size-4" />
            {t('research.decide.checkAll', { count: waiting.length })}
          </button>
        </SelectionBar>
      ) : (
        <>
          {menu}
          <FilterInput value={list.query} onChange={list.setQuery} placeholder={t('research.filter.articles')} />
        </>
      ),
    table: (
      <DataTable<ArticleRow, ArticleSort>
        id="research.articles"
        ariaLabel={t(`research.views.${view}`)}
        rows={list.pageRows}
        columns={columns}
        getRowId={(a) => a.id}
        getRowLabel={(a) => a.citekey}
        onOpen={(a) => onOpen(a.id)}
        currentId={open ?? null}
        selection={picked}
        onSelectionChange={setSelection}
        sort={list.sort}
        onSortChange={list.setSort}
        rowActions={(a) => <ActionsDropdown label={t('views.rowActions', { name: a.citekey })} entries={actions(a)} className={menuButton} />}
        rowMenu={actions}
        empty={empty}
        loading={loading}
      />
    ),
    articleIds: list.rows.map((a) => a.id),
    footer: <DataTableFooter selected={selected.length} total={list.rows.length} pagination={list.pagination} />,
  });
}

/* ---------- matrix ---------- */

function save(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One column per dimension, the ones that compare more articles first. The article stays in sight. */
export function MatrixView({ findings, references, loading, decisions, open, onOpen, menu, frame }: ViewProps) {
  const { t } = useTranslation();
  const [picked, setSelection] = useState(NO_SELECTION);
  const [chosen, setChosen] = useState(NO_SELECTION);
  const matrix = useMemo(() => buildMatrix(findings), [findings]);
  const dimensions = useMemo(
    () => matrix.dimensions.map((name) => ({ name, articles: matrix.rows.filter((r) => r.cells.has(name)).length })).sort((a, b) => b.articles - a.articles || a.name.localeCompare(b.name)),
    [matrix],
  );
  const shown = dimensions.some((d) => chosen.has(d.name)) ? dimensions.filter((d) => chosen.has(d.name)) : dimensions;
  const titles = useMemo(() => new Map(references.map((r) => [r.id, r.title])), [references]);
  const list = useRows<MatrixRow, 'key'>(matrix.rows, (r) => [r.citekey, titles.get(r.referenceId), ...[...r.cells.values()].flat().map((f) => f.statement)], { key: (r) => r.citekey }, { query: '', sort: { key: 'key', dir: 'asc' } });
  const current = findings.find((f) => f.id === open);
  // Previous and next go down the column: the same question, article by article.
  const column = current && (dimensions.find((d) => d.name.toLowerCase() === current.dimension.toLowerCase())?.name ?? '');
  const ids = column === undefined ? [] : list.rows.flatMap((r) => (r.cells.get(column) ?? []).map((f) => f.id));

  const columns: DataColumn<MatrixRow>[] = [
    { id: 'key', header: t('research.columns.article'), size: 184, fill: true, sortable: true, cell: (r) => <button type="button" onClick={() => onOpen(r.referenceId)} className="max-w-full truncate align-bottom font-mono text-[12px] hover:underline focus-visible:underline" title={titles.get(r.referenceId) ?? r.citekey}>{r.citekey}</button> },
    ...shown.map((d): DataColumn<MatrixRow> => ({
      id: `d:${d.name}`,
      header: d.name,
      size: 208,
      minSize: 112,
      cell: (r) => {
        const items = r.cells.get(d.name) ?? [];
        const at = items.findIndex((f) => f.id === open);
        const f = items[Math.max(0, at)];
        if (!f) return NONE;
        const inferred = f.kind !== 'source';
        return (
          // Again on the same cell: the next of its findings.
          <button
            type="button"
            aria-current={at >= 0 || undefined}
            onClick={() => onOpen(items[(at + 1) % items.length]!.id)}
            title={items.map((x) => x.statement).join('\n')}
            className="relative -mx-1.5 flex h-7 w-[calc(100%+0.75rem)] items-center gap-1.5 px-1.5 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current]:bg-primary/10"
          >
            {items.some(isPending) && <StatusMark status="pending" compact />}
            <span className={cn('min-w-0 flex-1 truncate', inferred && 'italic')}>{f.statement}</span>
            {inferred && <span className="sr-only">({t(`research.kind.${f.kind}`)})</span>}
            {items.length > 1 && <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{at >= 0 ? `${at + 1}/${items.length}` : `+${items.length - 1}`}</span>}
          </button>
        );
      },
    })),
  ];
  const actions = (r: MatrixRow): MenuEntry[] =>
    [...r.cells].flatMap(([d, items]) => items.map((f): MenuEntry => ({ type: 'item', id: f.id, label: `${d}: ${f.statement.length > 48 ? `${f.statement.slice(0, 48)}…` : f.statement}`, onSelect: () => onOpen(f.id) })));
  // The file says, cell by cell, what nobody has checked and what the source does not say.
  const describe = (f: ResearchFinding) => {
    const notes = [f.locator, f.kind !== 'source' && t(`research.kind.${f.kind}`), isPending(f) && t('research.status.pending')].filter(Boolean);
    return notes.length > 0 ? `${f.statement} (${notes.join(', ')})` : f.statement;
  };
  const toggle = (name: string) => {
    const next = new Set(chosen);
    if (!next.delete(name)) next.add(name);
    setChosen(next);
  };
  const empty = useEmpty(list.query, t('research.empty.matrix'));
  return frame({
    actions: matrix.rows.length > 0 && (
      <>
        <Button size="sm" variant="outline" onClick={() => save(matrixCsv(matrix, describe, t('research.reference')), 'matrix.csv', 'text/csv;charset=utf-8')}>
          <DownloadIcon data-icon="inline-start" />
          CSV
        </Button>
        <Button size="sm" variant="outline" onClick={() => save(matrixMarkdown(matrix, describe, t('research.reference')), 'matrix.md', 'text/markdown;charset=utf-8')}>
          <DownloadIcon data-icon="inline-start" />
          Markdown
        </Button>
      </>
    ),
    toolbar: (
      <>
        {menu}
        {dimensions.length > 1 && (
          <Popover.Root>
            <Popover.Trigger className={CONTROL}>
              <ListFilterIcon aria-hidden strokeWidth={1.5} className={cn('size-4', shown.length < dimensions.length ? 'text-primary' : 'text-muted-foreground')} />
              {t('research.filter.title')}
              {shown.length < dimensions.length && <span className="font-medium text-primary tabular-nums">{shown.length}</span>}
            </Popover.Trigger>
            <PopoverSurface label={t('research.filter.dimensions')} className="w-[280px]">
              <h3 className="flex h-9 items-center px-3 text-[12px] text-muted-foreground">{t('research.filter.dimensions')}</h3>
              <div className="max-h-[min(400px,50vh)] overflow-y-auto pb-1.5">
                {dimensions.map((d) => (
                  <label key={d.name} className="flex h-7 items-center gap-2.5 px-3 text-[13px] hover:bg-muted">
                    <Checkbox checked={chosen.has(d.name)} onCheckedChange={() => toggle(d.name)} />
                    <span title={d.name} className="min-w-0 flex-1 truncate">
                      {d.name}
                    </span>
                    <span className="text-[12px] text-muted-foreground tabular-nums">{d.articles}</span>
                  </label>
                ))}
              </div>
              <div className="flex h-10 items-center border-t border-border pr-1.5 pl-3 text-[13px]">
                <span aria-live="polite" className="flex-1 text-[12px] text-muted-foreground tabular-nums">
                  {t('research.filter.shown', { shown: shown.length, total: dimensions.length })}
                </span>
                <button type="button" disabled={shown.length === dimensions.length} onClick={() => setChosen(NO_SELECTION)} className="h-7 px-1.5 outline-none hover:bg-muted focus-visible:bg-muted disabled:text-muted-foreground/60 disabled:hover:bg-transparent">
                  {t('research.filter.clear')}
                </button>
              </div>
            </PopoverSurface>
          </Popover.Root>
        )}
        {dimensions.length > 0 && <em className="truncate pl-1 text-[12px] text-muted-foreground max-lg:hidden">{t('research.legend')}</em>}
        <FilterInput value={list.query} onChange={list.setQuery} placeholder={t('research.filter.matrix')} />
      </>
    ),
    table: (
      <div className="contents [&_td:nth-child(2)]:sticky [&_td:nth-child(2)]:left-0 [&_td:nth-child(2)]:z-[1] [&_td:nth-child(2)]:bg-background [&_th:nth-child(2)]:sticky [&_th:nth-child(2)]:left-0 [&_th:nth-child(2)]:z-[2] [&_th:nth-child(2)]:bg-background [&_tr:hover>td:nth-child(2)]:bg-surface">
        <DataTable<MatrixRow, 'key'>
          id="research.matrix"
          ariaLabel={t('research.views.matrix')}
          rows={list.pageRows}
          columns={columns}
          getRowId={(r) => r.referenceId}
          getRowLabel={(r) => r.citekey}
          selection={picked}
          onSelectionChange={setSelection}
          sort={list.sort}
          onSortChange={list.setSort}
          rowActions={(r) => <ActionsDropdown label={t('views.rowActions', { name: r.citekey })} entries={actions(r)} className={menuButton} />}
          rowMenu={actions}
          empty={empty}
          loading={loading}
        />
      </div>
    ),
    pane: current && <FindingPane finding={current} all={findings} references={references} decisions={decisions} ids={ids} onOpen={onOpen} onClose={() => onOpen(undefined)} />,
    articleIds: list.rows.map((r) => r.referenceId),
    footer: <DataTableFooter selected={picked.size} total={list.rows.length} pagination={list.pagination} />,
  });
}

/* ---------- gaps ---------- */

type GapSort = 'gap' | 'evidence' | 'status';
export function GapsView({ findings, references, loading, decisions, open, onOpen, menu, frame }: ViewProps) {
  const { t } = useTranslation();
  const [picked, setSelection] = useState(NO_SELECTION);
  const gaps = useMemo(() => findings.filter((f) => f.kind === 'gap'), [findings]);
  const list = useRows<ResearchFinding, GapSort>(gaps, (f) => [f.statement, f.counterSearch], { gap: (f) => f.statement, evidence: (f) => f.evidenceIds.length, status: (f) => ({ pending: 0, accepted: 1, rejected: 2 })[f.status] }, { query: '', sort: { key: 'status', dir: 'asc' } });
  const current = findings.find((f) => f.id === open);
  const columns: DataColumn<ResearchFinding>[] = [
    { id: 'gap', header: t('research.columns.gap'), size: 220, fill: true, sortable: true, cell: (f) => <span title={f.statement} className={cn(f.status === 'rejected' && 'text-muted-foreground')}>{f.statement}</span> },
    { id: 'evidence', header: t('research.columns.evidence'), size: 104, minSize: 80, align: 'right', sortable: true, yields: 1, cell: (f) => <span className="tabular-nums">{f.evidenceIds.length}</span> },
    { id: 'counterSearch', header: t('research.columns.counterSearch'), size: 144, minSize: 96, yields: 2, cell: (f) => t(f.counterSearch ? 'research.values.yes' : 'research.values.no') },
    { id: 'status', header: t('research.columns.status'), size: 128, minSize: 88, sortable: true, yields: 3, cell: (f) => <StatusMark status={f.status} /> },
  ];
  const actions = (f: ResearchFinding): MenuEntry[] => [
    { type: 'item', id: 'open', label: t('research.open'), icon: FolderOpenIcon, onSelect: () => onOpen(f.id) },
    isPending(f)
      ? { type: 'item', id: 'accept', label: t('research.decide.accept'), icon: CheckIcon, disabled: gapBlock(f, findings) !== null, onSelect: () => decisions.decide([f], 'accepted') }
      : { type: 'item', id: 'reopen', label: t('research.decide.reopen'), onSelect: () => decisions.decide([f], 'pending') },
  ];
  const empty = useEmpty(list.query, t('research.empty.gaps'));
  return frame({
    toolbar: (
      <>
        {menu}
        <FilterInput value={list.query} onChange={list.setQuery} placeholder={t('research.filter.gaps')} />
      </>
    ),
    table: (
      <DataTable<ResearchFinding, GapSort>
        id="research.gaps"
        ariaLabel={t('research.views.gaps')}
        rows={list.pageRows}
        columns={columns}
        getRowId={(f) => f.id}
        getRowLabel={(f) => f.statement}
        onOpen={(f) => onOpen(f.id)}
        currentId={current?.id ?? null}
        selection={picked}
        onSelectionChange={setSelection}
        sort={list.sort}
        onSortChange={list.setSort}
        rowActions={(f) => <ActionsDropdown label={t('views.rowActions', { name: f.statement })} entries={actions(f)} className={menuButton} />}
        rowMenu={actions}
        empty={empty}
        loading={loading}
      />
    ),
    pane: current && <FindingPane finding={current} all={findings} references={references} decisions={decisions} ids={list.rows.map((f) => f.id)} onOpen={onOpen} onClose={() => onOpen(undefined)} />,
    footer: <DataTableFooter selected={picked.size} total={list.rows.length} pagination={list.pagination} />,
  });
}

/* ---------- searches ---------- */

type SessionSort = 'search' | 'examined' | 'accepted' | 'updated';
export function SearchesView({ projectId, sessions, loading, open, onOpen, menu, frame }: ViewProps) {
  const { t, i18n } = useTranslation();
  const [picked, setSelection] = useState(NO_SELECTION);
  const list = useRows<ResearchSession, SessionSort>(sessions, (s) => [s.name, s.objective, ...s.databases], { search: (s) => s.name, examined: (s) => s.counts.examined, accepted: (s) => s.counts.accepted, updated: (s) => s.updatedAt }, { query: '', sort: { key: 'updated', dir: 'desc' } });
  const current = sessions.find((s) => s.id === open);
  const number = (n: number) => <span className="tabular-nums">{formatNumber(n, i18n.language)}</span>;
  const columns: DataColumn<ResearchSession>[] = [
    { id: 'search', header: t('research.columns.search'), size: 200, fill: true, sortable: true, cell: (s) => <span title={s.objective || s.name}>{s.name}</span> },
    { id: 'status', header: t('research.columns.status'), size: 104, minSize: 80, yields: 4, cell: (s) => t(`views.library.proposals.session.status.${s.status}`) },
    { id: 'databases', header: t('research.columns.databases'), size: 176, minSize: 96, yields: 1, cell: (s) => (s.databases.length > 0 ? <span title={s.databases.join(', ')} className="text-muted-foreground">{s.databases.join(', ')}</span> : NONE) },
    { id: 'queries', header: t('research.columns.queries'), size: 96, minSize: 80, align: 'right', yields: 2, cell: (s) => number(s.counts.queries) },
    { id: 'examined', header: t('research.columns.examined'), size: 112, minSize: 88, align: 'right', sortable: true, yields: 5, cell: (s) => number(s.counts.examined) },
    { id: 'accepted', header: t('research.columns.accepted'), size: 104, minSize: 88, align: 'right', sortable: true, yields: 6, cell: (s) => number(s.counts.accepted) },
    { id: 'updated', header: t('research.columns.updated'), size: 144, minSize: 88, sortable: true, yields: 0, cell: (s) => <time dateTime={s.updatedAt} title={formatDateTime(s.updatedAt, i18n.language)} className="text-muted-foreground tabular-nums">{formatRelativeTime(s.updatedAt, i18n.language)}</time> },
  ];
  const actions = (s: ResearchSession): MenuEntry[] => [{ type: 'item', id: 'open', label: t('research.open'), icon: FolderOpenIcon, onSelect: () => onOpen(s.id) }];
  const empty = useEmpty(list.query, t('research.empty.searches'));
  return frame({
    toolbar: (
      <>
        {menu}
        <FilterInput value={list.query} onChange={list.setQuery} placeholder={t('research.filter.searches')} />
      </>
    ),
    table: (
      <DataTable<ResearchSession, SessionSort>
        id="research.searches"
        ariaLabel={t('research.views.searches')}
        rows={list.pageRows}
        columns={columns}
        getRowId={(s) => s.id}
        getRowLabel={(s) => s.name}
        onOpen={(s) => onOpen(s.id)}
        currentId={current?.id ?? null}
        selection={picked}
        onSelectionChange={setSelection}
        sort={list.sort}
        onSortChange={list.setSort}
        rowActions={(s) => <ActionsDropdown label={t('views.rowActions', { name: s.name })} entries={actions(s)} className={menuButton} />}
        rowMenu={actions}
        empty={empty}
        loading={loading}
      />
    ),
    pane: current && <SessionPane projectId={projectId} session={current} ids={list.rows.map((s) => s.id)} onOpen={onOpen} onClose={() => onOpen(undefined)} />,
    footer: <DataTableFooter selected={picked.size} total={list.rows.length} pagination={list.pagination} />,
  });
}
