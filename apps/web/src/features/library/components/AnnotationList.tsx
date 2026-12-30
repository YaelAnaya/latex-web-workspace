import { Trash2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import type { TextAnchor } from '@/features/viewer/lib/text-anchor';
import type { Annotation } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { useCreateAnnotation, useDeleteAnnotation, useUpdateAnnotation } from '../annotations-api';
import { ANNOTATION_BG } from '../lib/annotation-color';
import { useLibraryErrorMessage } from '../use-library-error';

interface Props {
  referenceId: string;
  annotations: readonly Annotation[];
  /** The ones whose text is not on their page of this copy. */
  missing: ReadonlySet<string>;
  fresh: string | null;
  onGoTo: (page: number) => void;
  findPage: (anchor: TextAnchor) => Promise<number | null>;
}

export function AnnotationList({ annotations, ...props }: Props) {
  const { t } = useTranslation();
  if (annotations.length === 0) return <p className="p-3 text-[12.5px] text-pretty text-muted-foreground">{t('views.library.reader.empty')}</p>;
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto">
      {annotations.map((a) => (
        <Item key={a.id} annotation={a} {...props} />
      ))}
    </ul>
  );
}

function Item({ annotation: a, referenceId, missing, fresh, onGoTo, findPage }: Omit<Props, 'annotations'> & { annotation: Annotation }) {
  const { t } = useTranslation();
  const update = useUpdateAnnotation(referenceId);
  const remove = useDeleteAnnotation(referenceId);
  const restore = useCreateAnnotation(referenceId);
  const errorMessage = useLibraryErrorMessage();
  const [draft, setDraft] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const note = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (fresh === a.id) note.current?.focus();
  }, [fresh, a.id]);
  const onError = (error: unknown) => toast({ tone: 'error', title: t('views.library.reader.saveFailed'), description: errorMessage(error) });
  const save = () => {
    if (draft === null || draft.trim() === a.comment) return setDraft(null);
    // On an error the draft stays, so that nothing written is lost.
    update.mutate({ annotationId: a.id, comment: draft.trim() }, { onSuccess: () => setDraft(null), onError });
  };
  const lookFor = async () => {
    setSearching(true);
    const page = await findPage(a).catch(() => null);
    setSearching(false);
    if (page === null || page === a.page) return toast({ tone: 'info', title: t('views.library.reader.notFound') });
    update.mutate({ annotationId: a.id, page }, { onSuccess: () => onGoTo(page), onError });
  };
  const discard = () =>
    remove.mutate(a.id, {
      onSuccess: () => {
        const { page, quote, prefix, suffix, comment, color } = a;
        toast({ tone: 'info', title: t('views.library.reader.deleted'), action: { label: t('views.library.reader.undo'), run: () => restore.mutate({ page, quote, prefix, suffix, comment, color }, { onError }) } });
      },
      onError,
    });
  return (
    <li className="group relative border-b border-border py-2 pr-2 pl-4 text-[13px] leading-5">
      <span aria-hidden className={cn('absolute inset-y-2 left-1.5 w-1', ANNOTATION_BG[a.color])} />
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => onGoTo(a.page)} className="text-[12px] text-muted-foreground tabular-nums outline-none hover:text-foreground hover:underline focus-visible:underline">
          {t('editor.pdf.pageLabel', { page: a.page })}
        </button>
        <span className="flex-1" />
        <IconButton label={t('views.library.reader.delete')} disabled={remove.isPending} onClick={discard} className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          <Trash2Icon strokeWidth={1.5} />
        </IconButton>
      </div>
      {a.quote && <blockquote className="line-clamp-4 text-pretty break-words">{a.quote}</blockquote>}
      {missing.has(a.id) && (
        <p className="mt-1 text-[12px] text-pretty text-warning">
          {t('views.library.reader.missing')}{' '}
          <Button size="xs" variant="outline" disabled={searching} onClick={() => void lookFor()}>
            {t('views.library.reader.lookFor')}
          </Button>
        </p>
      )}
      <textarea
        ref={note}
        rows={1}
        aria-label={t('views.library.reader.note', { page: a.page })}
        placeholder={t('views.library.reader.notePlaceholder')}
        value={draft ?? a.comment}
        maxLength={4000}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur();
        }}
        className="mt-1 -ml-1.5 field-sizing-content min-h-7 w-full resize-none border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] leading-5 outline-none placeholder:text-muted-foreground hover:border-input focus-visible:border-ring"
      />
    </li>
  );
}
