import { Link } from '@tanstack/react-router';
import { CheckIcon, FolderInputIcon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { toast } from '@/components/app/toast/toast-store';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useFilteredProjects } from '@/features/projects/api';
import type { Reference } from '@/lib/api-contract';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useReplaceReference, useSetUsage } from '../api';
import type { ReferenceRow } from '../lib/library-row';
import { useLibraryErrorMessage } from '../use-library-error';
import { BibtexViewer } from './BibtexViewer';
import { ArticleFacts, ArticleHeading, Fact, Facts } from './Facts';
import { ReferenceLabels } from './ReferenceLabels';
import { ReferencePdf } from './ReferencePdf';

/** A reference of the library: the article, its PDF, the projects that use it and its BibTeX. */
export function ReferenceDetail({ row }: { row: ReferenceRow }) {
  const { t, i18n } = useTranslation();
  const ref = row.reference;
  const replace = useReplaceReference();
  return (
    <>
      <ArticleHeading row={row} />
      <Facts>
        <ArticleFacts row={row} doi={ref.doi} />
        <Fact label={t('views.library.inspector.updated')}>
          <time dateTime={ref.updatedAt} title={formatDateTime(ref.updatedAt, i18n.language)}>
            {formatRelativeTime(ref.updatedAt, i18n.language)}
          </time>
        </Fact>
      </Facts>
      <ReferenceLabels reference={ref} />
      <section aria-label={t('views.library.pdf.section')} className="mt-2 grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 border-t border-border pt-2 text-[13px]">
        <h4 className="pt-1.5 leading-5 text-muted-foreground">{t('views.library.pdf.section')}</h4>
        <ReferencePdf reference={ref} />
      </section>
      <Usage reference={ref} />
      <div className="mt-5">
        <BibtexViewer
          text={row.bibtex}
          save={{
            run: (bibtex, done) =>
              replace.mutate(
                { referenceId: ref.id, bibtex },
                {
                  onSuccess: (saved) => {
                    done();
                    toast({ tone: 'success', title: t('views.library.toasts.saved', { key: saved.citekey }) });
                  },
                },
              ),
            pending: replace.isPending,
            error: replace.error,
            reset: () => {
              if (replace.isError) replace.reset();
            },
            hint: t('views.library.inspector.bibtexHint'),
          }}
        />
      </div>
    </>
  );
}

/** Projects that use the reference: links, "stop using" per project and a picker to add more. */
function Usage({ reference: ref }: { reference: Reference }) {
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
    <section aria-label={t('views.library.columns.projects')} className="mt-2 grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 border-t border-border pt-2 text-[13px]">
      <h4 className="pt-1.5 leading-5 text-muted-foreground">{t('views.library.columns.projects')}</h4>
      <div className="min-w-0">
        <ul>
          {ref.projects.map((p) => (
            <li key={p.id} className="group flex h-8 items-center gap-2">
              <Link to="/projects/$projectId" params={{ projectId: p.id }} className="min-w-0 flex-1 truncate hover:underline focus-visible:underline" title={p.displayName}>
                {p.displayName}
              </Link>
              <IconButton label={t('views.library.inspector.stopUsing', { project: p.displayName })} disabled={usage.isPending} onClick={() => toggle(p, false)} className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                <XIcon strokeWidth={1.5} />
              </IconButton>
            </li>
          ))}
        </ul>
        <DropdownMenu>
          <DropdownMenuTrigger disabled={usage.isPending} className="-ml-2 inline-flex h-8 items-center gap-1.5 px-2 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted data-[state=open]:bg-muted">
            <FolderInputIcon aria-hidden strokeWidth={1.5} className="size-4" />
            {t('views.library.actions.useInProject')}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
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
    </section>
  );
}
