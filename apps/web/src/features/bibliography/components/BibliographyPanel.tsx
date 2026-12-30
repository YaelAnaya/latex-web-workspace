import { useQueryClient } from '@tanstack/react-query';
import { defaultRangeExtractor, observeElementRect, useVirtualizer, type Range } from '@tanstack/react-virtual';
import type { TFunction } from 'i18next';
import { ChevronDownIcon, ChevronRightIcon, LibraryIcon, PlusIcon, RefreshCwIcon, SearchIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { Button } from '@/components/ui/button';
import { useEditorTabs } from '@/features/editor/editor-context';
import { LANGUAGE_IDS } from '@/features/editor/lib/languages';
import { PanelHeader } from '@/features/projects/components/Explorer';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { invalidateLibrary, setReferenceUsage, useCreateReference, useLibraryFile, useProjectReferences } from '@/features/library/api';
import { libraryFileNeedsAttention } from '@/features/library/lib/file-status';
import { LIBRARY_FILE } from '@/features/library/lib/load-plan';
import { errorCode, LIBRARY_ERRORS, useLibraryErrorMessage } from '@/features/library/use-library-error';
import { FAILURE_MESSAGE_KEY, useBibliographyActions, type ActionFailure, type BibliographyActions } from '../use-bibliography-actions';
import { useBibliographyData, type BibliographyData } from '../use-bibliography-data';
import { useCitedKeys } from '../use-cited-keys';
import { CITE_COMMAND, type CiteCommand } from '../lib/citation';
import { checkReferences } from '../lib/checks';
import { FILTER, buildItems, type Filter } from '../lib/list';
import { ISSUE_KIND, filterRecords, type BibIssue, type BibRecord } from '../lib/merge';
import { BibliographyEntry, GroupHeader } from './BibliographyEntry';
import { LibrarySection } from './LibrarySection';
import { MoveToLibraryDialog } from './MoveToLibraryDialog';
import { ReferenceChecks } from './ReferenceChecks';
import { NewEntryDialog, type NewEntryResult } from './NewEntryDialog';
import '../scroll-fade.css';

/**
 * The list is windowed (NFR-01: thousands of entries): group headers and entries are items of one
 * virtual list, measured once rendered (an entry wraps over two or three lines) and estimated
 * until then, so only the visible items ± OVERSCAN are in the DOM.
 */
const ENTRY_ESTIMATE = 72;
const HEADER_HEIGHT = 28;
const OVERSCAN = 6;
/** Viewport assumed while the scroll area has no layout (hidden panel, jsdom): a screenful of rows, never "no rows". */
const FALLBACK_VIEWPORT = { width: 320, height: 600 };
/** PageUp/PageDown step when the viewport size is unknown. */
const DEFAULT_PAGE_STEP = 8;
const BIB_FILE = /\.bib$/i;

const FAILURE_KEY = FAILURE_MESSAGE_KEY;

const MALFORMED_KEY = {
  'missing-type': 'editor.bibliography.issue.malformed.missing-type',
  'missing-open': 'editor.bibliography.issue.malformed.missing-open',
  'missing-key': 'editor.bibliography.issue.malformed.missing-key',
  'expected-comma': 'editor.bibliography.issue.malformed.expected-comma',
  'expected-equals': 'editor.bibliography.issue.malformed.expected-equals',
  'expected-field-name': 'editor.bibliography.issue.malformed.expected-field-name',
  'expected-value': 'editor.bibliography.issue.malformed.expected-value',
  'unexpected-eof': 'editor.bibliography.issue.malformed.unexpected-eof',
} as const;

type Notice = { kind: 'info' | 'error'; text: string };

const FILTERS = [
  { id: FILTER.ALL, label: 'editor.bibliography.filter.all' },
  { id: FILTER.USED, label: 'editor.bibliography.filter.used' },
  { id: FILTER.UNUSED, label: 'editor.bibliography.filter.unused' },
] as const;

/** The two variants offered on hover: natbib's `\citep`/`\citet`, or the biblatex pair when that package is loaded. */
const NATBIB_VARIANTS: readonly CiteCommand[] = [CITE_COMMAND.CITEP, CITE_COMMAND.CITET];
function hoverVariants(suggested: readonly CiteCommand[]): readonly CiteCommand[] {
  const variants = suggested.filter((command) => command !== CITE_COMMAND.CITE).slice(0, 2);
  return variants.length === 2 ? variants : NATBIB_VARIANTS;
}

type Section = 'project' | 'library';

export function BibliographyPanel({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const data = useBibliographyData(projectId);
  const actions = useBibliographyActions(projectId);
  const uses = useCitedKeys();
  const { tabs, activePath } = useEditorTabs();
  const libraryRefs = useProjectReferences(projectId);
  const libraryFile = useLibraryFile(projectId);
  const createReference = useCreateReference();
  const libraryError = useLibraryErrorMessage();
  // The library is where references live (ADR-0010): the panel opens on it unless the project still
  // keeps entries in `.bib` files of its own. The index decides, so the panel waits for it (and shows its error) first.
  const [chosen, setSection] = useState<Section | null>(null);
  const section: Section = chosen ?? (data.loading || data.error != null || data.records.length > 0 ? 'project' : 'library');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [adding, setAdding] = useState(false);
  // Entries the project section lists after its search and filter (the footer count).
  const [listed, setListed] = useState(0);

  const activeTab = tabs.find((tab) => tab.path === activePath);
  const canCite = activeTab?.languageId === LANGUAGE_IDS.LATEX;
  // The preamble decides which pair of variants the hover actions offer; recomputed when the tabs change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const variants = useMemo(() => hoverVariants(actions.citeOptions().suggested), [tabs, activePath]);

  // A saved .bib changes what the server indexes: refetch when a dirty .bib buffer becomes clean.
  const dirtyBib = tabs.filter((tab) => tab.dirty && BIB_FILE.test(tab.path)).map((tab) => tab.path);
  const previousDirty = useRef(dirtyBib);
  const dirtyKey = dirtyBib.join('\n');
  useEffect(() => {
    const current = dirtyKey === '' ? [] : dirtyKey.split('\n');
    if (previousDirty.current.some((path) => !current.includes(path))) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).bibliography() });
    }
    previousDirty.current = current;
  }, [dirtyKey, projectId, queryClient]);

  /** "Añadir a la biblioteca": POST the entry's BibTeX (one entry) to the library. */
  const addToLibrary = async (record: BibRecord) => {
    const text = await actions.entryText(record.path, record.key, record.range.start);
    if (text === null) {
      setNotice({ kind: 'error', text: t('editor.bibliography.toLibrary.gone', { key: record.key, path: record.path }) });
      return;
    }
    createReference.mutate(text, {
      onSuccess: (ref) => setNotice({ kind: 'info', text: t('editor.bibliography.toLibrary.added', { key: ref.citekey }) }),
      onError: (error) =>
        setNotice({
          kind: 'error',
          text:
            errorCode(error) === LIBRARY_ERRORS.CITEKEY_TAKEN
              ? t('editor.bibliography.toLibrary.taken', { key: record.key })
              : t('editor.bibliography.toLibrary.failed', { message: libraryError(error) }),
        }),
    });
  };

  /** "Nueva entrada": the entry is registered in the library and used in this project (ADR-0010). */
  const createEntry = async (text: string, key: string): Promise<NewEntryResult> => {
    let referenceId: string;
    try {
      referenceId = (await createReference.mutateAsync(text)).id;
    } catch (error) {
      return { ok: false, taken: errorCode(error) === LIBRARY_ERRORS.CITEKEY_TAKEN, message: t('editor.bibliography.toLibrary.failed', { message: libraryError(error) }) };
    }
    let used: Notice = { kind: 'info', text: t('editor.bibliography.library.status.created', { key }) };
    try {
      await setReferenceUsage(projectId, referenceId, true);
    } catch (error) {
      used = { kind: 'error', text: t('editor.bibliography.library.status.createdNotUsed', { key, message: libraryError(error) }) };
    }
    invalidateLibrary(queryClient, [projectId]);
    setDialogOpen(false);
    setAdding(false);
    setSection('library');
    setNotice(used);
    return { ok: true };
  };

  const libraryCount = libraryRefs.data?.length ?? 0;
  const checks = useMemo(() => {
    if (data.loading || !libraryRefs.data) return [];
    const known = new Set([...data.keys, ...libraryRefs.data.map((r) => r.citekey.toLowerCase())]);
    const entries = [
      ...libraryRefs.data.map((r) => ({ key: r.citekey, type: r.entryType, title: r.title ?? null, author: r.author ?? null, year: r.year ?? null, doi: r.doi ?? null, fields: new Set(r.fields.map((f) => f.name)) })),
      ...data.records.map((r) => ({ key: r.key, type: r.type, title: r.title, author: r.author, year: r.year, doi: null })),
    ];
    // Without any bibliography file the project may define its entries in the text (`\\bibitem`).
    return checkReferences(entries, known.size > 0 ? uses.keys() : [], known);
  }, [data.loading, data.keys, data.records, libraryRefs.data, uses]);
  const attention = libraryFileNeedsAttention(libraryFile.data);
  const refresh = () => {
    data.refetch();
    void libraryRefs.refetch();
    void libraryFile.refetch();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('editor.bibliography.title')}>
        <IconButton label={t('editor.bibliography.refresh')} onClick={refresh}>
          <RefreshCwIcon strokeWidth={1.5} />
        </IconButton>
        {section === 'project' ? (
          <IconButton label={t('editor.bibliography.newEntry')} onClick={() => setDialogOpen(true)}>
            <PlusIcon strokeWidth={1.5} />
          </IconButton>
        ) : (
          <IconButton label={t('editor.bibliography.library.add')} onClick={() => setAdding(true)}>
            <PlusIcon strokeWidth={1.5} />
          </IconButton>
        )}
      </PanelHeader>
      <SectionTabs
        value={section}
        onChange={(next) => {
          setSection(next);
          setNotice(null);
        }}
        counts={{ project: data.records.length, library: libraryCount }}
        attention={attention}
      />

      <ReferenceChecks checks={checks} />

      {section === 'project' ? (
        <ProjectSection
          data={data}
          uses={uses}
          canCite={canCite}
          variants={variants}
          actions={actions}
          setNotice={setNotice}
          onNewEntry={() => setDialogOpen(true)}
          onMove={() => setMoving(true)}
          onAddToLibrary={(record) => void addToLibrary(record)}
          onListed={setListed}
        />
      ) : (
        <LibrarySection
          projectId={projectId}
          references={{ data: libraryRefs.data, isPending: libraryRefs.isPending, isFetching: libraryRefs.isFetching, error: libraryRefs.error, refetch: () => void libraryRefs.refetch() }}
          file={libraryFile.data}
          conflicts={data.libraryConflicts}
          uses={uses}
          canCite={canCite}
          variants={variants}
          actions={actions}
          notify={setNotice}
          adding={adding}
          onAddingChange={setAdding}
          onNewEntry={() => setDialogOpen(true)}
        />
      )}

      <p role="status" aria-live="polite" className={cn('min-h-0 shrink-0 px-3 text-[11px]', notice && 'py-1', notice?.kind === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
        {notice?.text}
      </p>
      {section === 'project' && data.records.length > 0 && (
        <p className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
          <span className="tabular-nums">{t('editor.bibliography.count', { count: listed })}</span> · <span>{canCite ? t('editor.bibliography.hint') : t('editor.bibliography.citeUnavailable')}</span>
        </p>
      )}
      {section === 'library' && libraryCount > 0 && !adding && (
        <p className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
          <span className="tabular-nums">{t('editor.bibliography.library.count', { count: libraryCount })}</span> · <span>{canCite ? t('editor.bibliography.hint') : t('editor.bibliography.citeUnavailable')}</span>
        </p>
      )}

      {dialogOpen && <NewEntryDialog existingKeys={data.keys} onClose={() => setDialogOpen(false)} onSubmit={createEntry} />}
      {moving && (
        <MoveToLibraryDialog
          projectId={projectId}
          files={data.files}
          rootTex={libraryFile.data?.rootTex ?? null}
          libraryPath={libraryFile.data?.path}
          actions={actions}
          onClose={(moved) => {
            setMoving(false);
            if (!moved) return;
            setNotice(null);
            setSection('library');
          }}
        />
      )}
    </div>
  );
}

/** "Proyecto / Biblioteca": where the listed references come from (the project's `.bib` files, or the library via `pliego.bib`). */
function SectionTabs({ value, onChange, counts, attention }: { value: Section; onChange: (next: Section) => void; counts: Record<Section, number>; attention: boolean }) {
  const { t } = useTranslation();
  const sections: Section[] = ['project', 'library'];
  return (
    <div
      role="tablist"
      aria-label={t('editor.bibliography.sections.label')}
      className="flex shrink-0 border-b border-border px-2 pt-1.5"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const next = value === 'project' ? 'library' : 'project';
        onChange(next);
        (e.currentTarget.querySelector(`[data-section="${next}"]`) as HTMLElement | null)?.focus();
      }}
    >
      {sections.map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          data-section={id}
          aria-selected={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => onChange(id)}
          className={cn(
            '-mb-px flex h-7 items-center gap-1.5 border-b-2 px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
            value === id ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {t(`editor.bibliography.sections.${id}`)}
          <span className="text-[11px] font-normal text-muted-foreground tabular-nums">{counts[id]}</span>
          {id === 'library' && attention && (
            <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          )}
        </button>
      ))}
    </div>
  );
}

interface ProjectSectionProps {
  data: BibliographyData;
  uses: ReadonlyMap<string, number>;
  canCite: boolean;
  variants: readonly CiteCommand[];
  actions: BibliographyActions;
  setNotice: (notice: Notice | null) => void;
  onNewEntry: () => void;
  /** Opens "move to the library" for the project's own entries. */
  onMove: () => void;
  onAddToLibrary: (record: BibRecord) => void;
  /** Reports how many entries are listed (after search and filter). */
  onListed: (count: number) => void;
}

/** The project's own `.bib` entries: search, usage filter, windowed list, warnings (library conflicts included). */
function ProjectSection({ data, uses, canCite, variants, actions, setNotice, onNewEntry, onMove, onAddToLibrary, onListed }: ProjectSectionProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>(FILTER.ALL);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Roving tabindex: the entry (0-based among entries, headers excluded) that holds the list's single tab stop.
  const [activeRow, setActiveRow] = useState(0);
  const pendingFocus = useRef<number | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(false);

  const filtered = useMemo(() => filterRecords(data.records, query), [data.records, query]);
  const items = useMemo(() => buildItems(filtered, uses, filter), [filtered, uses, filter]);
  // Positions of the entries and of the group headers inside `items`.
  const { entryAt, headerAt } = useMemo(() => {
    const entries: number[] = [];
    const headers: number[] = [];
    items.forEach((item, index) => (item.kind === 'entry' ? entries : headers).push(index));
    return { entryAt: entries, headerAt: headers };
  }, [items]);
  const multipleFiles = data.files.length > 1;
  const count = entryAt.length;
  useEffect(() => onListed(count), [count, onListed]);
  const active = Math.min(activeRow, Math.max(0, count - 1));
  /** The header of the group the viewport starts in: it stays pinned to the top while its entries scroll. */
  const stickyFor = (startIndex: number): number | undefined => headerAt.filter((index) => index <= startIndex).at(-1);
  // The virtualizer's functions are used only here (not passed to memoized children).
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (items[index]?.kind === 'header' ? HEADER_HEIGHT : ENTRY_ESTIMATE),
    getItemKey: (index) => {
      const item = items[index];
      return item?.kind === 'entry' ? `${item.record.path}:${item.record.range.start}` : `group:${item?.kind === 'header' ? item.group : index}`;
    },
    overscan: OVERSCAN,
    scrollPaddingStart: HEADER_HEIGHT,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => cb(rect.height > 0 ? rect : FALLBACK_VIEWPORT)),
    // A hidden panel (or jsdom) measures 0: keep the estimate instead of collapsing the rows.
    measureElement: (element, entry) => {
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      if (height > 0) return Math.round(height);
      return element.getAttribute('data-kind') === 'header' ? HEADER_HEIGHT : ENTRY_ESTIMATE;
    },
    rangeExtractor: (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      const sticky = stickyFor(range.startIndex);
      if (sticky !== undefined) indexes.add(sticky);
      // The tab stop must always exist in the DOM, even when scrolled far away from it.
      const tabStop = entryAt[active];
      if (tabStop !== undefined) indexes.add(tabStop);
      return [...indexes].sort((a, b) => a - b);
    },
  });
  const stickyIndex = stickyFor(virtualizer.range?.startIndex ?? 0);

  // Moves the roving focus; the row may not be rendered yet, so focus is applied after the render.
  const focusRow = (position: number) => {
    const next = Math.max(0, Math.min(count - 1, position));
    pendingFocus.current = next;
    setActiveRow(next);
    virtualizer.scrollToIndex(entryAt[next]!, { align: 'auto' });
  };
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-bib-row="${pendingFocus.current}"]`);
    if (!row) return;
    pendingFocus.current = null;
    row.focus();
  });

  const onListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    // Only the entries' main buttons take part (the hover actions keep their own keys).
    const target = event.target as HTMLElement;
    if (!target.hasAttribute('data-bib-row') || event.altKey || event.ctrlKey || event.metaKey) return;
    const position = Number(target.getAttribute('data-bib-row'));
    const viewport = scrollRef.current?.clientHeight ?? 0;
    const page = viewport > 0 ? Math.max(1, Math.floor(viewport / ENTRY_ESTIMATE) - 1) : DEFAULT_PAGE_STEP;
    const targets: Record<string, number> = {
      ArrowDown: position + 1,
      ArrowUp: position - 1,
      PageDown: position + page,
      PageUp: position - page,
      Home: 0,
      End: count - 1,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    focusRow(next);
  };

  const resetScroll = () => {
    setActiveRow(0);
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  const report = (result: { ok: boolean; reason?: ActionFailure }, success: string) =>
    setNotice(result.ok ? { kind: 'info', text: success } : { kind: 'error', text: t(FAILURE_KEY[result.reason ?? 'stale']) });

  const cite = (record: BibRecord, command: Parameters<BibliographyActions['insertCitation']>[1]) => {
    const result = actions.insertCitation(record.key, command);
    setNotice(
      result.ok ? { kind: 'info', text: t('editor.bibliography.status.cited', { text: result.value }) } : { kind: 'error', text: t(FAILURE_KEY[result.reason]) },
    );
  };

  const openRange = async (path: string, span: BibRecord['range']) => {
    const result = await actions.openRange(path, span);
    if (!result.ok) report(result, '');
    else setNotice(null);
  };

  const hasEntries = data.records.length > 0;

  return (
    <>
      <div className="shrink-0 space-y-2 border-b border-border p-2">
        <label className="flex h-7 items-center gap-2 border border-border bg-background px-2 focus-within:border-foreground/50">
          <SearchIcon aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              resetScroll();
            }}
            placeholder={t('editor.bibliography.searchPlaceholder')}
            aria-label={t('editor.bibliography.search')}
            className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
          />
        </label>
        <FilterChips
          value={filter}
          onChange={(next) => {
            setFilter(next);
            resetScroll();
          }}
        />
      </div>

      {hasEntries && (
        <div className="flex shrink-0 flex-col items-start gap-1.5 border-b border-border bg-surface px-3 py-2 text-[12px]">
          <p className="text-pretty text-muted-foreground">{t('editor.bibliography.move.notice', { count: data.records.length })}</p>
          <Button size="xs" variant="outline" onClick={onMove}>
            <LibraryIcon data-icon="inline-start" strokeWidth={1.5} />
            {t('editor.bibliography.move.action')}
          </Button>
        </div>
      )}

      {data.issues.length > 0 && (
        <IssuesList issues={data.issues} open={warningsOpen} onToggle={() => setWarningsOpen((v) => !v)} onOpen={(issue) => void openRange(issue.path, issue.range ?? { start: 0, end: 0 })} />
      )}

      {data.error != null && <InlineError title={t('editor.bibliography.loadFailed')} error={data.error} onRetry={data.refetch} retrying={data.fetching} />}
      <div ref={scrollRef} className="scroll-fade-y min-h-0 flex-1 overflow-y-auto">
        {data.error != null && !hasEntries ? null : data.loading && !hasEntries ? (
          <PanelSkeleton variant="entries" rows={5} label={t('common.loading')} />
        ) : !hasEntries ? (
          <EmptyState
            size="panel"
            illustration="citations"
            title={t('editor.bibliography.empty')}
            description={t('editor.bibliography.emptyDescription')}
            actions={
              <Button size="sm" onClick={onNewEntry}>
                <PlusIcon data-icon="inline-start" strokeWidth={1.5} />
                {t('editor.bibliography.addEntry')}
              </Button>
            }
          />
        ) : count === 0 ? (
          <p className="px-3 py-3 text-[12px] text-pretty text-muted-foreground">
            <span className="font-medium text-foreground">{t('editor.bibliography.noMatches')}</span> · {t('editor.bibliography.noMatchesDescription')}
          </p>
        ) : (
          <ul
            ref={listRef}
            role="list"
            aria-label={t('editor.bibliography.list')}
            onKeyDown={onListKeyDown}
            style={{ height: virtualizer.getTotalSize() }}
            className="relative m-0 list-none p-0"
          >
            {virtualizer.getVirtualItems().map((virtual) => {
              const item = items[virtual.index]!;
              const placement = {
                index: virtual.index,
                start: virtual.start,
                sticky: item.kind === 'header' && virtual.index === stickyIndex,
              };
              if (item.kind === 'header') return <GroupHeader key={virtual.key} group={item.group} count={item.count} placement={placement} measure={virtualizer.measureElement} />;
              const record = item.record;
              return (
                <BibliographyEntry
                  key={virtual.key}
                  record={record}
                  ordinal={item.ordinal}
                  total={count}
                  uses={item.uses}
                  placement={placement}
                  measure={virtualizer.measureElement}
                  tabStop={item.ordinal - 1 === active}
                  onFocusRow={setActiveRow}
                  showPath={multipleFiles}
                  canCite={canCite}
                  variants={variants}
                  onCite={(command) => cite(record, command)}
                  onOpen={() => void openRange(record.path, record.range)}
                  onAddToLibrary={() => onAddToLibrary(record)}
                  conflictWith={data.libraryConflicts.has(record.key.toLowerCase()) ? LIBRARY_FILE : null}
                />
              );
            })}
          </ul>
        )}
      </div>

    </>
  );
}

/** "Todas / En uso / Sin usar": a radiogroup of square chips (arrow keys move the selection). */
function FilterChips({ value, onChange }: { value: Filter; onChange: (next: Filter) => void }) {
  const { t } = useTranslation();
  const groupRef = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = FILTERS.findIndex((f) => f.id === value);
    const next = FILTERS[(at + step + FILTERS.length) % FILTERS.length]!;
    onChange(next.id);
    groupRef.current?.querySelector<HTMLElement>(`[data-filter="${next.id}"]`)?.focus();
  };
  return (
    <div ref={groupRef} role="radiogroup" aria-label={t('editor.bibliography.filter.label')} onKeyDown={onKeyDown} className="flex gap-1">
      {FILTERS.map((f) => (
        <button
          key={f.id}
          type="button"
          role="radio"
          data-filter={f.id}
          aria-checked={value === f.id}
          tabIndex={value === f.id ? 0 : -1}
          onClick={() => onChange(f.id)}
          className={cn(
            'h-6 border px-2 text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96]',
            value === f.id ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground hover:text-foreground',
          )}
        >
          {t(f.label)}
        </button>
      ))}
    </div>
  );
}

function issueText(issue: BibIssue, t: TFunction): string {
  if (issue.kind === ISSUE_KIND.DUPLICATE) {
    return t('editor.bibliography.issue.duplicate', {
      key: issue.key ?? '',
      where: issue.reason ?? t('editor.bibliography.sameFile'),
    });
  }
  if (issue.kind === ISSUE_KIND.LIBRARY_CONFLICT) return t('editor.bibliography.issue.libraryConflict', { key: issue.key ?? '', where: issue.reason ?? LIBRARY_FILE });
  if (issue.kind === ISSUE_KIND.UNREADABLE) return t('editor.bibliography.issue.unreadable', { message: issue.message });
  const known = issue.reason ? MALFORMED_KEY[issue.reason as keyof typeof MALFORMED_KEY] : undefined;
  return known ? t(known) : t('editor.bibliography.issue.malformed.fallback');
}

function IssuesList({ issues, open, onToggle, onOpen }: { issues: BibIssue[]; open: boolean; onToggle: () => void; onOpen: (issue: BibIssue) => void }) {
  const { t } = useTranslation();
  return (
    <div className="border-y border-border/60 px-3 py-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="bibliography-warnings"
        onClick={onToggle}
        className="flex w-full items-center gap-1 text-left text-[12px] text-amber-700 dark:text-amber-400"
      >
        {open ? <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5" /> : <ChevronRightIcon aria-hidden strokeWidth={1.5} className="size-3.5" />}
        <TriangleAlertIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
        <span className="sr-only">{t('editor.bibliography.warningsToggle')}: </span>
        {t('editor.bibliography.warnings', { count: issues.length })}
      </button>
      {open && (
        <ul id="bibliography-warnings" className="m-0 max-h-40 list-none overflow-y-auto p-0 pt-1">
          {issues.map((issue, index) => (
            <li key={`${issue.path}:${issue.kind}:${issue.range?.start ?? index}:${index}`}>
              <button type="button" onClick={() => onOpen(issue)} className="w-full px-1 py-0.5 text-left text-[11px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                <span className="font-mono text-muted-foreground">
                  {issue.path}
                  {issue.line !== null && ` · ${t('editor.bibliography.warningLine', { line: issue.line })}`}
                </span>
                <span className="block">{issueText(issue, t)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
