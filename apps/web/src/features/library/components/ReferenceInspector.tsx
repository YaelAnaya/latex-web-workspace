import { Link } from '@tanstack/react-router';
import { CheckIcon, ExternalLinkIcon, FolderInputIcon, Trash2Icon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { plainText } from '@/features/bibliography/lib/format';
import { useFilteredProjects } from '@/features/projects/api';
import type { Reference, ReferenceDetail } from '@/lib/api-contract';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useReference, useReplaceReference, useSetUsage } from '../api';
import { referenceBibtex } from '../lib/reference';
import { errorCode, LIBRARY_ERRORS, useLibraryErrorMessage } from '../use-library-error';

const STROKE = 1.5;

/** BibTeX `A and B and C` as a list in the UI language ("A, B y C"). */
function authorList(author: string, language: string): string {
  const names = author.split(/\s+and\s+/i).map((n) => n.trim()).filter(Boolean);
  const others = names.at(-1)?.toLowerCase() === 'others';
  const list = new Intl.ListFormat(language, { style: 'long', type: 'conjunction' }).format(others ? names.slice(0, -1) : names);
  return others ? `${list} et al.` : list;
}
const SECTION = 'border-b border-border px-4 py-3';
const LABEL = 'mb-1.5 text-[12px] text-muted-foreground';

/** Right-hand detail of the selected reference: metadata, projects that use it, BibTeX editing and delete. */
export function ReferenceInspector({ referenceId, onClose, onDelete }: { referenceId: string; onClose: () => void; onDelete: (refs: Reference[]) => void }) {
  const { t } = useTranslation();
  const detail = useReference(referenceId);
  const ref = detail.data;
  const gone = errorCode(detail.error) === LIBRARY_ERRORS.NOT_FOUND;
  return (
    <aside aria-label={t('views.library.inspector.label')} className="flex w-[400px] min-w-0 shrink-0 flex-col border-l border-border bg-background">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold" title={ref?.citekey}>
          {ref?.citekey ?? ''}
        </h2>
        <IconButton label={t('views.library.inspector.close')} onClick={onClose}>
          <XIcon strokeWidth={STROKE} />
        </IconButton>
      </header>
      {gone ? (
        <p className="px-4 py-6 text-[13px] text-muted-foreground">{t('views.library.inspector.gone')}</p>
      ) : detail.error != null && !ref ? (
        <InlineError title={t('views.library.inspector.loadFailed')} error={detail.error} onRetry={() => void detail.refetch()} retrying={detail.isFetching} />
      ) : !ref ? (
        <PanelSkeleton rows={6} label={t('common.loading')} />
      ) : (
        <Body reference={ref} onDelete={onDelete} />
      )}
    </aside>
  );
}

function Body({ reference: ref, onDelete }: { reference: ReferenceDetail; onDelete: (refs: Reference[]) => void }) {
  const { t, i18n } = useTranslation();
  const title = ref.title ? plainText(ref.title) : null;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className={SECTION}>
          <p className={cn('text-[14px] leading-snug font-semibold text-pretty', !title && 'font-normal text-muted-foreground')}>{title ?? t('views.library.untitled')}</p>
          {ref.author && <p className="mt-1 text-[13px] text-pretty text-foreground/80">{authorList(plainText(ref.author), i18n.language)}</p>}
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt className="text-muted-foreground">{t('views.library.inspector.type')}</dt>
            <dd className="font-mono text-[12px]">{ref.entryType}</dd>
            {ref.year && (
              <>
                <dt className="text-muted-foreground">{t('views.library.inspector.year')}</dt>
                <dd className="tabular-nums">{plainText(ref.year)}</dd>
              </>
            )}
            {ref.doi && (
              <>
                <dt className="text-muted-foreground">{t('views.library.inspector.doi')}</dt>
                <dd className="min-w-0">
                  <a href={`https://doi.org/${ref.doi}`} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 font-mono text-[12px] text-primary hover:underline">
                    <span className="truncate">{ref.doi}</span>
                    <ExternalLinkIcon aria-hidden strokeWidth={STROKE} className="size-3 shrink-0" />
                  </a>
                </dd>
              </>
            )}
          </dl>
        </section>
        <Usage reference={ref} />
        <BibtexEditor key={ref.id} reference={ref} />
      </div>
      <footer className="flex h-11 shrink-0 items-center gap-2 border-t border-border px-4">
        <time dateTime={ref.updatedAt} title={formatDateTime(ref.updatedAt, i18n.language)} className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
          {t('views.library.inspector.updated', { when: formatRelativeTime(ref.updatedAt, i18n.language) })}
        </time>
        <Button size="sm" variant="outline" className="text-error hover:text-error" onClick={() => onDelete([ref])}>
          <Trash2Icon data-icon="inline-start" strokeWidth={STROKE} />
          {t('views.library.actions.delete')}
        </Button>
      </footer>
    </>
  );
}

/** Projects that use the reference: links, "stop using" per project and a picker to add more. */
function Usage({ reference: ref }: { reference: ReferenceDetail }) {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active').data ?? [];
  const usage = useSetUsage();
  const errorMessage = useLibraryErrorMessage();
  const used = new Set(ref.projects.map((p) => p.id));
  const toggle = (project: { id: string; displayName: string }, on: boolean) =>
    usage.mutate(
      { referenceIds: [ref.id], projectId: project.id, used: on },
      {
        onSuccess: () =>
          toast(
            on
              ? { tone: 'success', title: t('views.library.toasts.used', { count: 1, project: project.displayName }), description: t('views.library.toasts.usedDescription'), scope: project.displayName }
              : { tone: 'info', title: t('views.library.toasts.removed', { key: ref.citekey, project: project.displayName }), scope: project.displayName },
          ),
        onError: (error) => toast({ tone: 'error', title: t('views.library.toasts.useFailed'), description: errorMessage(error) }),
      },
    );
  return (
    <section className={SECTION} aria-labelledby="inspector-usage">
      <div className="flex items-center justify-between gap-2">
        <h3 id="inspector-usage" className={cn(LABEL, 'mb-0')}>
          {t('views.library.inspector.usedIn')}
        </h3>
        <DropdownMenu>
          <DropdownMenuTrigger disabled={usage.isPending} className="inline-flex h-7 items-center gap-1.5 px-2 text-[12px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted data-[state=open]:bg-muted">
            <FolderInputIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
            {t('views.library.actions.useInProject')}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
            <DropdownMenuLabel>{t('views.projects.title')}</DropdownMenuLabel>
            {projects.length === 0 ? (
              <DropdownMenuItem disabled>{t('views.library.actions.noProjects')}</DropdownMenuItem>
            ) : (
              projects.map((p) => (
                <DropdownMenuItem key={p.id} onSelect={(e) => (e.preventDefault(), toggle(p, !used.has(p.id)))}>
                  <CheckIcon aria-hidden className={cn('size-3.5', !used.has(p.id) && 'invisible')} />
                  <span className="truncate">{p.displayName}</span>
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {ref.projects.length === 0 ? (
        <p className="mt-1 text-[12.5px] text-muted-foreground">{t('views.library.inspector.notUsed')}</p>
      ) : (
        <ul className="mt-1 flex flex-col">
          {ref.projects.map((p) => (
            <li key={p.id} className="group flex h-8 items-center gap-2 text-[13px]">
              <Link to="/projects/$projectId" params={{ projectId: p.id }} className="min-w-0 flex-1 truncate hover:underline focus-visible:underline" title={p.displayName}>
                {p.displayName}
              </Link>
              <IconButton label={t('views.library.inspector.stopUsing', { project: p.displayName })} disabled={usage.isPending} onClick={() => toggle(p, false)} className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                <XIcon strokeWidth={STROKE} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The entry's BibTeX, editable; saving replaces the reference (PUT) and regenerates the projects that use it. */
function BibtexEditor({ reference: ref }: { reference: ReferenceDetail }) {
  const { t } = useTranslation();
  const replace = useReplaceReference();
  const errorMessage = useLibraryErrorMessage();
  const server = referenceBibtex(ref);
  // `server`: the stored text last seen; `base`: what the draft started from (the saved text after a save).
  const [state, setState] = useState({ server, base: server, draft: server });
  // The stored text changed (elsewhere, or our save came back normalised): follow it unless the user is editing.
  if (server !== state.server) setState(state.draft === state.base ? { server, base: server, draft: server } : { ...state, server });
  const dirty = state.draft !== state.base;
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || replace.isPending) return;
    const bibtex = state.draft;
    replace.mutate(
      { referenceId: ref.id, bibtex },
      {
        onSuccess: (saved) => {
          setState((s) => ({ ...s, base: bibtex, draft: s.draft === bibtex ? bibtex : s.draft }));
          toast({ tone: 'success', title: t('views.library.toasts.saved', { key: saved.citekey }) });
        },
      },
    );
  };
  const error = replace.error;
  const detail = error && errorCode(error) === LIBRARY_ERRORS.BIBTEX_INVALID && 'detail' in error ? String(error.detail) : null;
  return (
    <form onSubmit={save} className={cn(SECTION, 'border-b-0')}>
      <label htmlFor="inspector-bibtex" className={cn(LABEL, 'block')}>
        {t('views.library.inspector.bibtex')}
      </label>
      <textarea
        id="inspector-bibtex"
        value={state.draft}
        onChange={(e) => {
          if (replace.isError) replace.reset();
          setState((s) => ({ ...s, draft: e.target.value }));
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 's') {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        spellCheck={false}
        aria-invalid={replace.isError || undefined}
        aria-describedby="inspector-bibtex-hint"
        className="block max-h-[28rem] min-h-40 w-full resize-y border [field-sizing:content] border-border bg-surface px-2.5 py-2 font-mono text-[12px] leading-[1.55] outline-none focus-visible:border-ring aria-[invalid]:border-error"
      />
      {replace.isError ? (
        <p role="alert" id="inspector-bibtex-hint" className="mt-1.5 text-[12px] text-pretty text-error">
          {errorMessage(error)}
          {detail && <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">{detail}</span>}
        </p>
      ) : (
        <p id="inspector-bibtex-hint" className="mt-1.5 text-[12px] text-pretty text-muted-foreground">
          {t('views.library.inspector.bibtexHint')}
        </p>
      )}
      <div className="mt-2.5 flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!dirty || replace.isPending}
          onClick={() => {
            replace.reset();
            setState({ server, base: server, draft: server });
          }}
        >
          {t('views.library.inspector.discard')}
        </Button>
        <Button type="submit" size="sm" disabled={!dirty || replace.isPending}>
          {replace.isPending ? t('views.library.inspector.saving') : t('views.library.inspector.save')}
        </Button>
      </div>
    </form>
  );
}
