import { Link, getRouteApi } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, BookmarkPlusIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { Toaster } from '@/components/app/toast/Toaster';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { plainText } from '@/features/bibliography/lib/format';
import { fetchReference } from '@/features/library/api';
import { useAnnotations, useCreateAnnotation } from '@/features/library/annotations-api';
import { AnnotationList } from '@/features/library/components/AnnotationList';
import { HighlightBar } from '@/features/library/components/HighlightBar';
import { ReferencePdf } from '@/features/library/components/ReferencePdf';
import { lastPage, rememberPage } from '@/features/library/lib/last-page';
import { referenceFileUrl } from '@/features/library/lib/reference-file';
import { useLibraryErrorMessage } from '@/features/library/use-library-error';
import { PdfViewer, type PdfViewerHandle } from '@/features/viewer/components/PdfViewer';
import type { TextAnchor } from '@/features/viewer/lib/text-anchor';
import type { Annotation, AnnotationColor } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

const route = getRouteApi('/app/library/$referenceId/read');
const NONE: Annotation[] = [];

/** The PDF of a reference with its notes (ADR-0017). The notes are there also without the PDF. */
export function ReaderPage() {
  const { t } = useTranslation();
  const { referenceId } = route.useParams();
  const reference = useQuery({ queryKey: [...queryKeys.library.list(), referenceId], queryFn: ({ signal }) => fetchReference(referenceId, signal) });
  const annotations = useAnnotations(referenceId).data ?? NONE;
  const create = useCreateAnnotation(referenceId);
  const errorMessage = useLibraryErrorMessage();
  const viewer = useRef<PdfViewerHandle>(null);
  const pages = useRef<HTMLDivElement>(null);
  const [initialPage] = useState(() => lastPage(referenceId));
  const [page, setPage] = useState(initialPage);
  /** Annotations whose text is not on their page of this copy. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  /** The one just made: its note is ready to be written. */
  const [fresh, setFresh] = useState<string | null>(null);
  const marks = useMemo(() => annotations.filter((a) => a.quote !== ''), [annotations]);

  const ref = reference.data;
  const title = ref ? (ref.title ? plainText(ref.title) : ref.citekey) : '';
  useEffect(() => {
    if (title) document.title = `${title} · ${t('app.name')}`;
  }, [title, t]);

  const located = (id: string, found: boolean) =>
    setMissing((prev) => {
      if (prev.has(id) === !found) return prev;
      const next = new Set(prev);
      if (found) next.delete(id);
      else next.add(id);
      return next;
    });
  const add = (at: number, anchor: TextAnchor, color: AnnotationColor) =>
    create.mutate(
      { page: at, ...anchor, comment: '', color },
      { onSuccess: (a) => setFresh(a.id), onError: (error) => toast({ tone: 'error', title: t('views.library.reader.saveFailed'), description: errorMessage(error) }) },
    );

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-2 text-[13px]">
        <Button asChild size="sm" variant="ghost">
          <Link to="/library">
            <ArrowLeftIcon data-icon="inline-start" />
            {t('shell.nav.library')}
          </Link>
        </Button>
        {ref && (
          <>
            <h1 className="min-w-0 truncate font-medium" title={title}>
              {title}
            </h1>
            <span className="shrink-0 font-mono text-[12px] text-muted-foreground">{ref.citekey}</span>
          </>
        )}
      </header>
      <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 outline-none max-md:flex-col">
        <div ref={pages} className="min-h-0 min-w-0 flex-1">
          {reference.isError ? (
            <InlineError title={t('views.library.reader.loadFailed')} error={reference.error} onRetry={() => void reference.refetch()} retrying={reference.isFetching} />
          ) : ref && !ref.file ? (
            <div className="grid h-full content-center">
              <EmptyState illustration="pdf" title={t('views.library.reader.noPdf')} description={t('views.library.reader.noPdfDescription')} className="py-4" />
              <div className="mx-auto w-64">
                <ReferencePdf reference={ref} />
              </div>
            </div>
          ) : (
            <PdfViewer
              ref={viewer}
              source={ref?.file ? { key: `${ref.id}:${ref.file.addedAt}`, url: referenceFileUrl(ref.id) } : null}
              downloadUrl={ref ? referenceFileUrl(ref.id) : undefined}
              hasSource={false}
              empty={<span />}
              initialPage={initialPage}
              onPageChange={(n) => {
                setPage(n);
                rememberPage(referenceId, n);
              }}
              marks={marks}
              onMarkLocated={located}
            />
          )}
        </div>
        <aside aria-label={t('views.library.reader.notes')} className="flex min-h-0 w-80 shrink-0 flex-col border-border max-md:h-2/5 max-md:w-full max-md:border-t md:border-l">
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-2 pl-3 text-[13px]">
            <h2 className="flex-1 font-medium">{t('views.library.reader.notes')}</h2>
            {ref?.file && (
              <Button size="xs" variant="ghost" disabled={create.isPending} onClick={() => add(page, { quote: '', prefix: '', suffix: '' }, 'yellow')}>
                <BookmarkPlusIcon data-icon="inline-start" />
                {t('views.library.reader.markPage', { page })}
              </Button>
            )}
          </div>
          <AnnotationList referenceId={referenceId} annotations={annotations} missing={missing} fresh={fresh} onGoTo={(n) => viewer.current?.goToPage(n)} findPage={(a) => viewer.current?.findPage(a) ?? Promise.resolve(null)} />
        </aside>
      </main>
      <HighlightBar within={pages} onPick={add} />
      <Toaster />
    </div>
  );
}
