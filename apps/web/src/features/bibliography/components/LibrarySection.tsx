import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PlusIcon, QuoteIcon, SearchIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { documentQueryOptions } from '@/features/editor/api';
import { useEditorSessionInstance, useEditorTabs } from '@/features/editor/editor-context';
import { createReference, invalidateLibrary, setReferenceUsage, useAdoptLibraryFileEdits, useLibrarySearch, useLinkLookup, useReferenceUsage, useRestoreLibraryFile } from '@/features/library/api';
import { isLink, LINK_ERROR, LinkError } from '@/features/library/lib/link-resolver';
import { loadsLibraryFile, planLibraryLoad } from '@/features/library/lib/load-plan';
import { entryInfo } from '@/features/library/lib/placement';
import { filterReferences, keyId } from '@/features/library/lib/reference';
import { useLibraryErrorMessage } from '@/features/library/use-library-error';
import type { LibraryFileStatus, Reference } from '@/lib/api-contract';
import { formatCitation, type CiteCommand } from '../lib/citation';
import { formatAuthors, periodAfter, plainText } from '../lib/format';
import { FAILURE_MESSAGE_KEY, type BibliographyActions } from '../use-bibliography-actions';

const STROKE = 1.5;
const SEARCH_DEBOUNCE_MS = 200;
/** A link asks public registries, so a hand-typed one waits for a longer pause than the search. */
const LINK_DEBOUNCE_MS = 600;
/** `pending` marker of the citation that is not in the library yet (it has no id). */
const NEW_REFERENCE = ':new';
const ACTION_BUTTON =
  'h-6 border border-border bg-background px-1.5 font-mono text-[11px] text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50';
const ICON_BUTTON =
  'flex size-6 items-center justify-center border border-border bg-background text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50';

export type Notify = (notice: { kind: 'info' | 'error'; text: string } | null) => void;

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

/** `Authors (year). Title.` from a library reference (plain text). */
function Summary({ reference: r }: { reference: Pick<Reference, 'author' | 'title' | 'year' | 'entryType'> }) {
  const { t } = useTranslation();
  const authors = formatAuthors(r.author ? plainText(r.author) : null);
  const title = r.title ? plainText(r.title) : t('editor.bibliography.untitled');
  return (
    <span className="block text-[12.5px] leading-snug text-pretty">
      {authors && <>{authors} </>}
      {r.year && <>({plainText(r.year)}). </>}
      <i>{title}</i>
      {periodAfter(title)}
      <span className="sr-only"> ({r.entryType})</span>
    </span>
  );
}

interface LibrarySectionProps {
  projectId: string;
  references: { data: Reference[] | undefined; isPending: boolean; isFetching: boolean; error: unknown; refetch: () => void };
  file: LibraryFileStatus | undefined;
  /** Lowercased key → project `.bib` path, for keys also defined there. */
  conflicts: ReadonlyMap<string, string>;
  uses: ReadonlyMap<string, number>;
  canCite: boolean;
  variants: readonly CiteCommand[];
  actions: BibliographyActions;
  notify: Notify;
  adding: boolean;
  onAddingChange: (adding: boolean) => void;
  /** Opens "New entry", for a reference with no link or DOI to look up. */
  onNewEntry: () => void;
}

/**
 * The "Biblioteca" section of the reference panel: the library references this project uses (they
 * reach the build through the generated `pliego.bib`), adding more from the library, and the state
 * of `pliego.bib` with its fixes (ADR-0007 §3).
 */
export function LibrarySection({ projectId, references, file, conflicts, uses, canCite, variants, actions, notify, adding, onAddingChange, onNewEntry }: LibrarySectionProps) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const usage = useReferenceUsage(projectId);
  const [query, setQuery] = useState('');
  const refs = useMemo(() => references.data ?? [], [references.data]);
  const visible = useMemo(() => filterReferences(refs, query), [refs, query]);

  const cite = (ref: Reference, command: CiteCommand) => {
    const result = actions.insertCitation(ref.citekey, command);
    notify(result.ok ? { kind: 'info', text: t('editor.bibliography.status.cited', { text: result.value }) } : { kind: 'error', text: t(FAILURE_MESSAGE_KEY[result.reason]) });
  };
  const remove = (ref: Reference) =>
    usage.mutate(
      { referenceId: ref.id, used: false },
      {
        onSuccess: () => notify({ kind: 'info', text: t('editor.bibliography.library.status.removed', { key: ref.citekey }) }),
        onError: (error) => notify({ kind: 'error', text: t('editor.bibliography.library.status.failed', { message: errorMessage(error) }) }),
      },
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <LibraryFileNotice projectId={projectId} status={file} actions={actions} notify={notify} />
      {adding ? (
        <AddFromLibrary projectId={projectId} used={refs} canCite={canCite} actions={actions} notify={notify} onNewEntry={onNewEntry} onDone={() => onAddingChange(false)} />
      ) : (
        <>
          {refs.length > 0 && (
            <div className="shrink-0 border-b border-border p-2">
              <SearchBox value={query} onChange={setQuery} label={t('editor.bibliography.library.search')} placeholder={t('editor.bibliography.library.searchPlaceholder')} />
            </div>
          )}
          {references.error != null && (
            <InlineError title={t('editor.bibliography.library.loadFailed')} error={references.error} onRetry={references.refetch} retrying={references.isFetching} />
          )}
          <div className="scroll-fade-y min-h-0 flex-1 overflow-y-auto">
            {references.error != null && refs.length === 0 ? null : references.isPending ? (
              <PanelSkeleton variant="entries" rows={3} label={t('common.loading')} />
            ) : refs.length === 0 ? (
              <EmptyState
                size="panel"
                illustration="library"
                title={t('editor.bibliography.library.empty')}
                description={t('editor.bibliography.library.emptyDescription')}
                actions={
                  <Button size="sm" onClick={() => onAddingChange(true)}>
                    <PlusIcon data-icon="inline-start" strokeWidth={STROKE} />
                    {t('editor.bibliography.library.add')}
                  </Button>
                }
              />
            ) : visible.length === 0 ? (
              <p className="px-3 py-3 text-[12px] text-pretty text-muted-foreground">
                <span className="font-medium text-foreground">{t('editor.bibliography.noMatches')}</span> · {t('editor.bibliography.noMatchesDescription')}
              </p>
            ) : (
              <ul aria-label={t('editor.bibliography.library.list')} className="m-0 list-none p-0">
                {visible.map((ref, index) => (
                  <LibraryRow
                    key={ref.id}
                    reference={ref}
                    ordinal={index + 1}
                    uses={uses.get(ref.citekey) ?? 0}
                    conflictWith={conflicts.get(keyId(ref.citekey)) ?? null}
                    canCite={canCite}
                    variants={variants}
                    onCite={(command) => cite(ref, command)}
                    onRemove={() => remove(ref)}
                    removing={usage.isPending && usage.variables?.referenceId === ref.id}
                  />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function SearchBox({ value, onChange, label, placeholder, autoFocus = false }: { value: string; onChange: (v: string) => void; label: string; placeholder: string; autoFocus?: boolean }) {
  return (
    <label className="flex h-7 items-center gap-2 border border-border bg-background px-2 focus-within:border-foreground/50">
      <SearchIcon aria-hidden strokeWidth={STROKE} className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        type="search"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && value && (e.stopPropagation(), onChange(''))}
        placeholder={placeholder}
        aria-label={label}
        className="min-w-0 flex-1 bg-transparent text-[12px] outline-none [&::-webkit-search-cancel-button]:hidden"
      />
    </label>
  );
}

function LibraryRow({
  reference: ref,
  ordinal,
  uses,
  conflictWith,
  canCite,
  variants,
  onCite,
  onRemove,
  removing,
}: {
  reference: Reference;
  ordinal: number;
  uses: number;
  conflictWith: string | null;
  canCite: boolean;
  variants: readonly CiteCommand[];
  onCite: (command: CiteCommand) => void;
  onRemove: () => void;
  removing: boolean;
}) {
  const { t } = useTranslation();
  return (
    <li className="group border-b border-border/70">
      <div className="relative">
        <button
          type="button"
          onClick={() => onCite('cite')}
          title={t('editor.bibliography.insertCommand', { text: formatCitation('cite', [ref.citekey]) })}
          className="flex w-full cursor-default gap-2 px-3 py-2 text-left outline-none group-focus-within:bg-muted/70 group-hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <span aria-hidden className="w-6 shrink-0 pt-px text-right text-[11px] text-muted-foreground tabular-nums">
            [{ordinal}]
          </span>
          <span className="min-w-0 flex-1">
            <Summary reference={ref} />
            <span className="mt-1 flex h-6 items-center gap-2">
              <span className="truncate font-mono text-[11px] text-muted-foreground">{ref.citekey}</span>
              {conflictWith && (
                <span className="flex shrink-0 items-center gap-1 border border-warning/50 px-1 text-[10.5px] text-warning" title={t('editor.bibliography.library.conflictTitle', { path: conflictWith })}>
                  <TriangleAlertIcon aria-hidden strokeWidth={STROKE} className="size-3" />
                  {t('editor.bibliography.library.conflict', { path: conflictWith })}
                </span>
              )}
              <span className="flex-1" />
              {uses > 0 && (
                <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                  <span aria-hidden>{uses}×</span>
                  <span className="sr-only">{t('editor.bibliography.usage', { count: uses })}</span>
                </span>
              )}
            </span>
          </span>
        </button>
        <span className="pointer-events-none absolute right-2 bottom-2 flex gap-px bg-gradient-to-l from-muted from-70% to-transparent pl-4 opacity-0 transition-opacity duration-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          {variants.map((command) => (
            <button
              key={command}
              type="button"
              disabled={!canCite}
              aria-label={t('editor.bibliography.insertCommand', { text: formatCitation(command, [ref.citekey]) })}
              onClick={() => onCite(command)}
              className={ACTION_BUTTON}
            >
              {`\\${command}`}
            </button>
          ))}
          <button type="button" disabled={removing} aria-label={t('editor.bibliography.library.remove', { key: ref.citekey })} title={t('editor.bibliography.library.remove', { key: ref.citekey })} onClick={onRemove} className={ICON_BUTTON}>
            <XIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
          </button>
        </span>
      </div>
    </li>
  );
}

/** One candidate of "add from the library": its summary and the two ways to add it, or that the project already has it. */
function CandidateRow({
  summary,
  citekey,
  note,
  inProject,
  busy,
  canCite,
  addLabel,
  citeLabel,
  onAdd,
}: {
  summary: Pick<Reference, 'author' | 'title' | 'year' | 'entryType'>;
  citekey: string;
  /** Where the candidate comes from, when it is not a plain search result. */
  note?: string;
  inProject: boolean;
  busy: boolean;
  canCite: boolean;
  addLabel: string;
  citeLabel: string;
  onAdd: (citeIt: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <li className="flex items-start gap-2 border-b border-border/70 px-3 py-2">
      <span className="min-w-0 flex-1">
        {note && <span className="mb-0.5 block text-[11px] text-muted-foreground">{note}</span>}
        <Summary reference={summary} />
        <span className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">{citekey}</span>
      </span>
      {inProject ? (
        <span className="shrink-0 pt-0.5 text-[11px] text-muted-foreground">{t('editor.bibliography.library.inProject')}</span>
      ) : (
        <span className="flex shrink-0 gap-px">
          <button type="button" disabled={busy || !canCite} aria-label={citeLabel} title={citeLabel} onClick={() => onAdd(true)} className={ICON_BUTTON}>
            <QuoteIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
          </button>
          <button type="button" disabled={busy} aria-label={addLabel} title={addLabel} onClick={() => onAdd(false)} className={ICON_BUTTON}>
            <PlusIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
          </button>
        </span>
      )}
    </li>
  );
}

/**
 * Inline search over the whole library: add a reference to the project, or add it and cite it at
 * the cursor. A link, a DOI or an arXiv id in the box is looked up instead (ADR-0009): the article
 * the library already has is offered as it is, and a new one is registered in the library on the
 * way to the project, so the library stays the one register of what the projects cite.
 */
function AddFromLibrary({ projectId, used, canCite, actions, notify, onNewEntry, onDone }: { projectId: string; used: readonly Reference[]; canCite: boolean; actions: BibliographyActions; notify: Notify; onNewEntry: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useLibraryErrorMessage();
  const [query, setQuery] = useState('');
  const debounced = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const settled = useDebounced(query.trim(), LINK_DEBOUNCE_MS);
  const linkTyped = isLink(query.trim());
  const link = linkTyped && settled === query.trim() ? settled : null;
  const search = useLibrarySearch(debounced, !linkTyped);
  const lookup = useLinkLookup(link);
  const usedIds = useMemo(() => new Set(used.map((r) => r.id)), [used]);
  const [pending, setPending] = useState<string | null>(null);

  const add = async (ref: Reference, citeIt: boolean, created = false) => {
    setPending(ref.id);
    try {
      await setReferenceUsage(projectId, ref.id, true);
    } catch (error) {
      notify({ kind: 'error', text: t('editor.bibliography.library.status.failed', { message: errorMessage(error) }) });
      return;
    } finally {
      setPending(null);
      invalidateLibrary(queryClient, [projectId]);
    }
    if (!citeIt) {
      notify({ kind: 'info', text: t(created ? 'editor.bibliography.library.status.created' : 'editor.bibliography.library.status.used', { key: ref.citekey }) });
      return;
    }
    const result = actions.insertCitation(ref.citekey, 'cite');
    notify(
      result.ok
        ? { kind: 'info', text: t(created ? 'editor.bibliography.library.status.citedAndCreated' : 'editor.bibliography.library.status.citedAndUsed', { text: result.value, key: ref.citekey }) }
        : { kind: 'error', text: t(FAILURE_MESSAGE_KEY[result.reason]) },
    );
  };
  /** A citation the library does not have: registered there first, then used here like any other. */
  const addNew = async (bibtex: string, citeIt: boolean) => {
    setPending(NEW_REFERENCE);
    let ref: Reference;
    try {
      ref = await createReference(bibtex);
    } catch (error) {
      setPending(null);
      invalidateLibrary(queryClient, []);
      notify({ kind: 'error', text: t('editor.bibliography.toLibrary.failed', { message: errorMessage(error) }) });
      return;
    }
    await add(ref, citeIt, true);
  };

  const items = search.data?.items ?? [];
  const placement = lookup.placement.data;
  const fresh = placement?.kind === 'new' ? entryInfo(placement.bibtex) : null;
  let body: ReactNode;
  if (linkTyped) {
    if (lookup.citation.error != null || (placement?.kind === 'new' && !fresh)) {
      const code = lookup.citation.error instanceof LinkError ? lookup.citation.error.code : lookup.citation.error != null ? LINK_ERROR.NETWORK : LINK_ERROR.SERVICE;
      body = (
        <p role="alert" className="px-3 py-3 text-[12px] text-pretty text-error">
          {t(`views.library.import.link.error.${code}`)}
          {(code === LINK_ERROR.BLOCKED_IEEE || code === LINK_ERROR.BLOCKED_SCOPUS) && (
            <>
              {' '}
              <Link to="/library" className="text-foreground underline underline-offset-2">
                {t('editor.bibliography.library.openLibrary')}
              </Link>
            </>
          )}
        </p>
      );
    } else if (lookup.placement.error != null) {
      body = <InlineError title={t('editor.bibliography.library.loadFailed')} error={lookup.placement.error} onRetry={() => void lookup.placement.refetch()} retrying={lookup.placement.isFetching} />;
    } else if (!placement) {
      body = (
        <p role="status" className="px-3 py-3 text-[12px] text-muted-foreground">
          {t('editor.bibliography.library.link.looking')}
        </p>
      );
    } else {
      body = (
        <ul aria-label={t('editor.bibliography.library.link.result')} className="m-0 list-none p-0">
          {placement.kind === 'existing' ? (
            <CandidateRow
              summary={placement.reference}
              citekey={placement.reference.citekey}
              note={t('editor.bibliography.library.link.existing')}
              inProject={usedIds.has(placement.reference.id)}
              busy={pending !== null}
              canCite={canCite}
              addLabel={t('editor.bibliography.library.use', { key: placement.reference.citekey })}
              citeLabel={t('editor.bibliography.library.useAndCite', { key: placement.reference.citekey })}
              onAdd={(citeIt) => void add(placement.reference, citeIt)}
            />
          ) : (
            <CandidateRow
              summary={fresh!}
              citekey={placement.citekey}
              note={t('editor.bibliography.library.link.new')}
              inProject={false}
              busy={pending !== null}
              canCite={canCite}
              addLabel={t('editor.bibliography.library.link.add', { key: placement.citekey })}
              citeLabel={t('editor.bibliography.library.link.addAndCite', { key: placement.citekey })}
              onAdd={(citeIt) => void addNew(placement.bibtex, citeIt)}
            />
          )}
        </ul>
      );
    }
  } else if (search.error != null && items.length === 0) body = <InlineError title={t('editor.bibliography.library.loadFailed')} error={search.error} onRetry={() => void search.refetch()} retrying={search.isFetching} />;
  else if (search.isPending) body = <PanelSkeleton variant="entries" rows={3} label={t('common.loading')} />;
  else if (items.length === 0)
    body = (
      <p className="px-3 py-3 text-[12px] text-pretty text-muted-foreground">
        {debounced ? (
          t('editor.bibliography.library.addEmpty')
        ) : (
          <>
            {t('editor.bibliography.library.libraryEmpty')}{' '}
            <Link to="/library" className="text-foreground underline underline-offset-2">
              {t('editor.bibliography.library.openLibrary')}
            </Link>
          </>
        )}
      </p>
    );
  else
    body = (
      <ul aria-label={t('editor.bibliography.library.addResults')} className="m-0 list-none p-0">
        {items.map((ref) => (
          <CandidateRow
            key={ref.id}
            summary={ref}
            citekey={ref.citekey}
            inProject={usedIds.has(ref.id)}
            busy={pending !== null}
            canCite={canCite}
            addLabel={t('editor.bibliography.library.use', { key: ref.citekey })}
            citeLabel={t('editor.bibliography.library.useAndCite', { key: ref.citekey })}
            onAdd={(citeIt) => void add(ref, citeIt)}
          />
        ))}
      </ul>
    );

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border p-2">
        <div className="min-w-0 flex-1">
          <SearchBox autoFocus value={query} onChange={setQuery} label={t('editor.bibliography.library.addSearch')} placeholder={t('editor.bibliography.library.addPlaceholder')} />
        </div>
        <Button size="sm" variant="outline" onClick={onDone}>
          {t('editor.bibliography.library.done')}
        </Button>
      </div>
      {/* No scroll fade here: its mask left this list unpainted in Chromium when the results arrive after the container. */}
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
      <p className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
        {t('editor.bibliography.library.byHandHint')}{' '}
        <button type="button" onClick={onNewEntry} className="text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          {t('editor.bibliography.library.byHand')}
        </button>
      </p>
    </>
  );
}

function Notice({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="shrink-0 border-b border-border bg-warning/[0.06] px-3 py-2.5 text-[12px]">
      <p className="flex items-start gap-1.5 font-medium text-foreground">
        <TriangleAlertIcon aria-hidden strokeWidth={STROKE} className="mt-px size-3.5 shrink-0 text-warning" />
        <span className="text-pretty">{title}</span>
      </p>
      {description && <p className="mt-0.5 pl-5 text-pretty text-muted-foreground">{description}</p>}
      {children && <div className="mt-2 flex flex-wrap gap-1.5 pl-5">{children}</div>}
    </div>
  );
}

/**
 * State of the generated `pliego.bib`: edited on disk (restore or adopt), deleted or out of date
 * (regenerate), unwritable; and the offer to load it from the root `.tex` with one undoable edit.
 */
function LibraryFileNotice({ projectId, status, actions, notify }: { projectId: string; status: LibraryFileStatus | undefined; actions: BibliographyActions; notify: Notify }) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const session = useEditorSessionInstance();
  useEditorTabs(); // re-render when the root buffer is opened, edited (dirty) or saved
  const restore = useRestoreLibraryFile(projectId);
  const adopt = useAdoptLibraryFileEdits(projectId);
  const [confirmRestore, setConfirmRestore] = useState(false);

  const rootTex = status?.rootTex ?? null;
  const needsLoad = !!status && status.referenceCount > 0 && !status.loaded && status.state !== 'unavailable' && !!rootTex;
  const open = rootTex !== null && session.has(rootTex);
  const rootDoc = useQuery({ ...documentQueryOptions(projectId, rootTex ?? ''), enabled: needsLoad && !open });
  if (!status) return null;

  const busy = restore.isPending || adopt.isPending;
  const failed = (error: unknown) => notify({ kind: 'error', text: errorMessage(error) });
  const runRestore = () =>
    restore.mutate(undefined, {
      onSuccess: () => notify({ kind: 'info', text: t('editor.bibliography.library.file.restored') }),
      onError: failed,
    });
  const runAdopt = () =>
    adopt.mutate(undefined, {
      onSuccess: (r) => notify({ kind: 'info', text: t('editor.bibliography.library.file.adopted', { created: r.created.length, updated: r.updated.length, removed: r.removed.length }) }),
      onError: failed,
    });

  const notices: ReactNode[] = [];
  if (status.state === 'modified') {
    notices.push(
      <Notice key="modified" title={t('editor.bibliography.library.file.modified')} description={t('editor.bibliography.library.file.modifiedDescription')}>
        <Button size="xs" variant="outline" disabled={busy} onClick={runAdopt}>
          {t('editor.bibliography.library.file.adopt')}
        </Button>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmRestore(true)}>
          {t('editor.bibliography.library.file.restore')}
        </Button>
      </Notice>,
    );
  } else if (status.state === 'missing' && status.referenceCount > 0) {
    notices.push(
      <Notice key="missing" title={t('editor.bibliography.library.file.missing')} description={t('editor.bibliography.library.file.missingDescription')}>
        <Button size="xs" variant="outline" disabled={busy} onClick={runRestore}>
          {t('editor.bibliography.library.file.regenerate')}
        </Button>
      </Notice>,
    );
  } else if (status.state === 'synced' && status.stale) {
    notices.push(
      <Notice key="stale" title={t('editor.bibliography.library.file.stale')} description={t('editor.bibliography.library.file.staleDescription')}>
        <Button size="xs" variant="outline" disabled={busy} onClick={runRestore}>
          {t('editor.bibliography.library.file.update')}
        </Button>
      </Notice>,
    );
  } else if (status.state === 'unavailable') {
    notices.push(<Notice key="unavailable" title={t('editor.bibliography.library.file.unavailable')} description={t('editor.bibliography.library.file.unavailableDescription')} />);
  }

  if (status.referenceCount > 0 && !status.loaded && status.state !== 'unavailable') {
    if (!rootTex) {
      notices.push(<Notice key="no-root" title={t('editor.bibliography.library.file.noRoot')} />);
    } else {
      const text = open ? session.getText(rootTex) : (rootDoc.data?.text ?? null);
      const plan = text !== null ? planLibraryLoad(text, status.path) : null;
      if (text !== null && loadsLibraryFile(text, status.path)) {
        // The buffer already loads it: only the save is missing.
        if (open && session.isDirty(rootTex)) notices.push(<p key="unsaved" className="shrink-0 border-b border-border px-3 py-2 text-[12px] text-muted-foreground">{t('editor.bibliography.library.file.unsaved', { path: rootTex })}</p>);
      } else {
        notices.push(
          <Notice key="load" title={t('editor.bibliography.library.file.notLoaded', { root: rootTex })} description={t('editor.bibliography.library.file.notLoadedDescription')}>
            {plan && (
              <Button
                size="xs"
                variant="outline"
                className="max-w-full min-w-0 font-mono"
                title={t('editor.bibliography.library.file.insert', { command: plan.preview })}
                onClick={() =>
                  void actions.loadLibraryFile(rootTex, status.path).then((result) =>
                    notify(
                      result.ok
                        ? { kind: 'info', text: t('editor.bibliography.library.file.inserted', { command: result.value.preview, path: rootTex }) }
                        : { kind: 'error', text: t(FAILURE_MESSAGE_KEY[result.reason]) },
                    ),
                  )
                }
              >
                <span className="truncate">{t('editor.bibliography.library.file.insert', { command: plan.preview })}</span>
              </Button>
            )}
          </Notice>,
        );
      }
    }
  }

  return (
    <>
      {notices.length > 0 && (
        <section aria-label={t('editor.bibliography.library.file.label')} className="flex shrink-0 flex-col">
          {notices}
        </section>
      )}
      <AlertDialog open={confirmRestore} onOpenChange={setConfirmRestore}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('editor.bibliography.library.file.restoreTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('editor.bibliography.library.file.restoreDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={runRestore}>
              {t('editor.bibliography.library.file.restore')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
