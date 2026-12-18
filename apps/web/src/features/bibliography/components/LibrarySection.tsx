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
import { invalidateLibrary, setReferenceUsage, useAdoptLibraryFileEdits, useLibrarySearch, useReferenceUsage, useRestoreLibraryFile } from '@/features/library/api';
import { loadsLibraryFile, planLibraryLoad } from '@/features/library/lib/load-plan';
import { filterReferences, keyId } from '@/features/library/lib/reference';
import { useLibraryErrorMessage } from '@/features/library/use-library-error';
import type { LibraryFileStatus, Reference } from '@/lib/api-contract';
import { formatCitation, type CiteCommand } from '../lib/citation';
import { formatAuthors, periodAfter, plainText } from '../lib/format';
import { FAILURE_MESSAGE_KEY, type BibliographyActions } from '../use-bibliography-actions';

const STROKE = 1.5;
const SEARCH_DEBOUNCE_MS = 200;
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
function Summary({ reference: r }: { reference: Reference }) {
  const { t } = useTranslation();
  const authors = formatAuthors(r.author ? plainText(r.author) : null);
  const title = r.title ? plainText(r.title) : t('workspace.bibliography.untitled');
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
}

/**
 * The "Biblioteca" section of the reference panel: the library references this project uses (they
 * reach the build through the generated `pliego.bib`), adding more from the library, and the state
 * of `pliego.bib` with its fixes (ADR-0007 §3).
 */
export function LibrarySection({ projectId, references, file, conflicts, uses, canCite, variants, actions, notify, adding, onAddingChange }: LibrarySectionProps) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const usage = useReferenceUsage(projectId);
  const [query, setQuery] = useState('');
  const refs = useMemo(() => references.data ?? [], [references.data]);
  const visible = useMemo(() => filterReferences(refs, query), [refs, query]);

  const cite = (ref: Reference, command: CiteCommand) => {
    const result = actions.insertCitation(ref.citekey, command);
    notify(result.ok ? { kind: 'info', text: t('workspace.bibliography.status.cited', { text: result.value }) } : { kind: 'error', text: t(FAILURE_MESSAGE_KEY[result.reason]) });
  };
  const remove = (ref: Reference) =>
    usage.mutate(
      { referenceId: ref.id, used: false },
      {
        onSuccess: () => notify({ kind: 'info', text: t('workspace.bibliography.library.status.removed', { key: ref.citekey }) }),
        onError: (error) => notify({ kind: 'error', text: t('workspace.bibliography.library.status.failed', { message: errorMessage(error) }) }),
      },
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <LibraryFileNotice projectId={projectId} status={file} actions={actions} notify={notify} />
      {adding ? (
        <AddFromLibrary projectId={projectId} used={refs} canCite={canCite} actions={actions} notify={notify} onDone={() => onAddingChange(false)} />
      ) : (
        <>
          {refs.length > 0 && (
            <div className="shrink-0 border-b border-border p-2">
              <SearchBox value={query} onChange={setQuery} label={t('workspace.bibliography.library.search')} placeholder={t('workspace.bibliography.library.searchPlaceholder')} />
            </div>
          )}
          {references.error != null && (
            <InlineError title={t('workspace.bibliography.library.loadFailed')} error={references.error} onRetry={references.refetch} retrying={references.isFetching} />
          )}
          <div className="scroll-fade-y min-h-0 flex-1 overflow-y-auto">
            {references.error != null && refs.length === 0 ? null : references.isPending ? (
              <PanelSkeleton variant="entries" rows={3} label={t('common.loading')} />
            ) : refs.length === 0 ? (
              <EmptyState
                size="panel"
                illustration="library"
                title={t('workspace.bibliography.library.empty')}
                description={t('workspace.bibliography.library.emptyDescription')}
                actions={
                  <Button size="sm" onClick={() => onAddingChange(true)}>
                    <PlusIcon data-icon="inline-start" strokeWidth={STROKE} />
                    {t('workspace.bibliography.library.add')}
                  </Button>
                }
              />
            ) : visible.length === 0 ? (
              <p className="px-3 py-3 text-[12px] text-pretty text-muted-foreground">
                <span className="font-medium text-foreground">{t('workspace.bibliography.noMatches')}</span> · {t('workspace.bibliography.noMatchesDescription')}
              </p>
            ) : (
              <ul aria-label={t('workspace.bibliography.library.list')} className="m-0 list-none p-0">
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
          title={t('workspace.bibliography.insertCommand', { text: formatCitation('cite', [ref.citekey]) })}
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
                <span className="flex shrink-0 items-center gap-1 border border-warning/50 px-1 text-[10.5px] text-warning" title={t('workspace.bibliography.library.conflictTitle', { path: conflictWith })}>
                  <TriangleAlertIcon aria-hidden strokeWidth={STROKE} className="size-3" />
                  {t('workspace.bibliography.library.conflict', { path: conflictWith })}
                </span>
              )}
              <span className="flex-1" />
              {uses > 0 && (
                <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                  <span aria-hidden>{uses}×</span>
                  <span className="sr-only">{t('workspace.bibliography.usage', { count: uses })}</span>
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
              aria-label={t('workspace.bibliography.insertCommand', { text: formatCitation(command, [ref.citekey]) })}
              onClick={() => onCite(command)}
              className={ACTION_BUTTON}
            >
              {`\\${command}`}
            </button>
          ))}
          <button type="button" disabled={removing} aria-label={t('workspace.bibliography.library.remove', { key: ref.citekey })} title={t('workspace.bibliography.library.remove', { key: ref.citekey })} onClick={onRemove} className={ICON_BUTTON}>
            <XIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
          </button>
        </span>
      </div>
    </li>
  );
}

/** Inline search over the whole library: add a reference to the project, or add it and cite it at the cursor. */
function AddFromLibrary({ projectId, used, canCite, actions, notify, onDone }: { projectId: string; used: readonly Reference[]; canCite: boolean; actions: BibliographyActions; notify: Notify; onDone: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useLibraryErrorMessage();
  const [query, setQuery] = useState('');
  const debounced = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const search = useLibrarySearch(debounced);
  const usedIds = useMemo(() => new Set(used.map((r) => r.id)), [used]);
  const [pending, setPending] = useState<string | null>(null);

  const add = async (ref: Reference, citeIt: boolean) => {
    setPending(ref.id);
    try {
      await setReferenceUsage(projectId, ref.id, true);
    } catch (error) {
      notify({ kind: 'error', text: t('workspace.bibliography.library.status.failed', { message: errorMessage(error) }) });
      return;
    } finally {
      setPending(null);
      invalidateLibrary(queryClient, [projectId]);
    }
    if (!citeIt) {
      notify({ kind: 'info', text: t('workspace.bibliography.library.status.used', { key: ref.citekey }) });
      return;
    }
    const result = actions.insertCitation(ref.citekey, 'cite');
    notify(
      result.ok
        ? { kind: 'info', text: t('workspace.bibliography.library.status.citedAndUsed', { text: result.value, key: ref.citekey }) }
        : { kind: 'error', text: t(FAILURE_MESSAGE_KEY[result.reason]) },
    );
  };

  const items = search.data?.items ?? [];
  let body: ReactNode;
  if (search.error != null && items.length === 0) body = <InlineError title={t('workspace.bibliography.library.loadFailed')} error={search.error} onRetry={() => void search.refetch()} retrying={search.isFetching} />;
  else if (search.isPending) body = <PanelSkeleton variant="entries" rows={3} label={t('common.loading')} />;
  else if (items.length === 0)
    body = (
      <p className="px-3 py-3 text-[12px] text-pretty text-muted-foreground">
        {debounced ? (
          t('workspace.bibliography.library.addEmpty')
        ) : (
          <>
            {t('workspace.bibliography.library.libraryEmpty')}{' '}
            <Link to="/library" className="text-foreground underline underline-offset-2">
              {t('workspace.bibliography.library.openLibrary')}
            </Link>
          </>
        )}
      </p>
    );
  else
    body = (
      <ul aria-label={t('workspace.bibliography.library.addResults')} className="m-0 list-none p-0">
        {items.map((ref) => {
          const inProject = usedIds.has(ref.id);
          return (
            <li key={ref.id} className="flex items-start gap-2 border-b border-border/70 px-3 py-2">
              <span className="min-w-0 flex-1">
                <Summary reference={ref} />
                <span className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">{ref.citekey}</span>
              </span>
              {inProject ? (
                <span className="shrink-0 pt-0.5 text-[11px] text-muted-foreground">{t('workspace.bibliography.library.inProject')}</span>
              ) : (
                <span className="flex shrink-0 gap-px">
                  <button
                    type="button"
                    disabled={pending !== null || !canCite}
                    aria-label={t('workspace.bibliography.library.useAndCite', { key: ref.citekey })}
                    title={t('workspace.bibliography.library.useAndCite', { key: ref.citekey })}
                    onClick={() => void add(ref, true)}
                    className={ICON_BUTTON}
                  >
                    <QuoteIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={pending !== null}
                    aria-label={t('workspace.bibliography.library.use', { key: ref.citekey })}
                    title={t('workspace.bibliography.library.use', { key: ref.citekey })}
                    onClick={() => void add(ref, false)}
                    className={ICON_BUTTON}
                  >
                    <PlusIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border p-2">
        <div className="min-w-0 flex-1">
          <SearchBox autoFocus value={query} onChange={setQuery} label={t('workspace.bibliography.library.addSearch')} placeholder={t('workspace.bibliography.library.addPlaceholder')} />
        </div>
        <Button size="sm" variant="outline" onClick={onDone}>
          {t('workspace.bibliography.library.done')}
        </Button>
      </div>
      <div className="scroll-fade-y min-h-0 flex-1 overflow-y-auto">{body}</div>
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
      onSuccess: () => notify({ kind: 'info', text: t('workspace.bibliography.library.file.restored') }),
      onError: failed,
    });
  const runAdopt = () =>
    adopt.mutate(undefined, {
      onSuccess: (r) => notify({ kind: 'info', text: t('workspace.bibliography.library.file.adopted', { created: r.created.length, updated: r.updated.length, removed: r.removed.length }) }),
      onError: failed,
    });

  const notices: ReactNode[] = [];
  if (status.state === 'modified') {
    notices.push(
      <Notice key="modified" title={t('workspace.bibliography.library.file.modified')} description={t('workspace.bibliography.library.file.modifiedDescription')}>
        <Button size="xs" variant="outline" disabled={busy} onClick={runAdopt}>
          {t('workspace.bibliography.library.file.adopt')}
        </Button>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirmRestore(true)}>
          {t('workspace.bibliography.library.file.restore')}
        </Button>
      </Notice>,
    );
  } else if (status.state === 'missing' && status.referenceCount > 0) {
    notices.push(
      <Notice key="missing" title={t('workspace.bibliography.library.file.missing')} description={t('workspace.bibliography.library.file.missingDescription')}>
        <Button size="xs" variant="outline" disabled={busy} onClick={runRestore}>
          {t('workspace.bibliography.library.file.regenerate')}
        </Button>
      </Notice>,
    );
  } else if (status.state === 'synced' && status.stale) {
    notices.push(
      <Notice key="stale" title={t('workspace.bibliography.library.file.stale')} description={t('workspace.bibliography.library.file.staleDescription')}>
        <Button size="xs" variant="outline" disabled={busy} onClick={runRestore}>
          {t('workspace.bibliography.library.file.update')}
        </Button>
      </Notice>,
    );
  } else if (status.state === 'unavailable') {
    notices.push(<Notice key="unavailable" title={t('workspace.bibliography.library.file.unavailable')} description={t('workspace.bibliography.library.file.unavailableDescription')} />);
  }

  if (status.referenceCount > 0 && !status.loaded && status.state !== 'unavailable') {
    if (!rootTex) {
      notices.push(<Notice key="no-root" title={t('workspace.bibliography.library.file.noRoot')} />);
    } else {
      const text = open ? session.getText(rootTex) : (rootDoc.data?.text ?? null);
      const plan = text !== null ? planLibraryLoad(text, status.path) : null;
      if (text !== null && loadsLibraryFile(text, status.path)) {
        // The buffer already loads it: only the save is missing.
        if (open && session.isDirty(rootTex)) notices.push(<p key="unsaved" className="shrink-0 border-b border-border px-3 py-2 text-[12px] text-muted-foreground">{t('workspace.bibliography.library.file.unsaved', { path: rootTex })}</p>);
      } else {
        notices.push(
          <Notice key="load" title={t('workspace.bibliography.library.file.notLoaded', { root: rootTex })} description={t('workspace.bibliography.library.file.notLoadedDescription')}>
            {plan && (
              <Button
                size="xs"
                variant="outline"
                className="max-w-full min-w-0 font-mono"
                title={t('workspace.bibliography.library.file.insert', { command: plan.preview })}
                onClick={() =>
                  void actions.loadLibraryFile(rootTex, status.path).then((result) =>
                    notify(
                      result.ok
                        ? { kind: 'info', text: t('workspace.bibliography.library.file.inserted', { command: result.value.preview, path: rootTex }) }
                        : { kind: 'error', text: t(FAILURE_MESSAGE_KEY[result.reason]) },
                    ),
                  )
                }
              >
                <span className="truncate">{t('workspace.bibliography.library.file.insert', { command: plan.preview })}</span>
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
        <section aria-label={t('workspace.bibliography.library.file.label')} className="flex shrink-0 flex-col">
          {notices}
        </section>
      )}
      <AlertDialog open={confirmRestore} onOpenChange={setConfirmRestore}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('workspace.bibliography.library.file.restoreTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('workspace.bibliography.library.file.restoreDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={runRestore}>
              {t('workspace.bibliography.library.file.restore')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
