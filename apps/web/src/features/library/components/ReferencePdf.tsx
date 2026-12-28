import { ExternalLinkIcon, FileUpIcon, Trash2Icon } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { toast } from '@/components/app/toast/toast-store';
import type { Reference } from '@/lib/api-contract';
import { formatSize } from '@/lib/format';
import { useDeleteReferenceFile, useSaveReferenceFile } from '../api';
import { articleUrl, daysLeft, referenceFileUrl } from '../lib/reference-file';
import { useLibraryErrorMessage } from '../use-library-error';

const STROKE = 1.5;
const LINK = 'inline-flex items-center gap-1 text-[13px] text-primary hover:underline';

/** The temporary PDF of the inspected reference: open, replace and remove, or where to get it. */
export function ReferencePdf({ reference: ref }: { reference: Reference }) {
  const { t, i18n } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const save = useSaveReferenceFile();
  const remove = useDeleteReferenceFile();
  const errorMessage = useLibraryErrorMessage();
  const busy = save.isPending || remove.isPending;
  const article = articleUrl(ref);
  const days = ref.file ? daysLeft(ref.file.expiresAt) : 0;
  return (
    <div className="flex min-h-8 items-center gap-1">
      <div className="min-w-0 flex-1">
        {ref.file ? (
          <>
            <a href={referenceFileUrl(ref.id)} target="_blank" rel="noreferrer" className={LINK}>
              {t('views.library.pdf.open')}
              <ExternalLinkIcon aria-hidden strokeWidth={STROKE} className="size-3 shrink-0" />
            </a>
            <p className="text-[12px] text-muted-foreground" title={ref.file.originalName}>
              {formatSize(ref.file.sizeBytes, i18n.language)} · {days > 0 ? t('views.library.pdf.expires', { count: days }) : t('views.library.pdf.expiresToday')}
            </p>
          </>
        ) : (
          <>
            <p className="text-[12.5px] text-muted-foreground">{t('views.library.pdf.none')}</p>
            {article && (
              <a href={article} target="_blank" rel="noreferrer" className={LINK}>
                {t('views.library.pdf.article')}
                <ExternalLinkIcon aria-hidden strokeWidth={STROKE} className="size-3 shrink-0" />
              </a>
            )}
          </>
        )}
      </div>
      <IconButton label={t(ref.file ? 'views.library.pdf.replace' : 'views.library.pdf.attach')} disabled={busy} onClick={() => input.current?.click()}>
        <FileUpIcon strokeWidth={STROKE} />
      </IconButton>
      {ref.file && (
        <IconButton
          label={t('views.library.pdf.remove')}
          disabled={busy}
          onClick={() => remove.mutate(ref.id, { onError: (error) => toast({ tone: 'error', title: t('views.library.pdf.removeFailed'), description: errorMessage(error) }) })}
        >
          <Trash2Icon strokeWidth={STROKE} />
        </IconButton>
      )}
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        tabIndex={-1}
        aria-label={t('views.library.pdf.attach')}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          save.mutate(
            { referenceId: ref.id, file },
            {
              onSuccess: () => toast({ tone: 'success', title: t('views.library.pdf.saved', { count: 1 }) }),
              onError: (error) => toast({ tone: 'error', title: t('views.library.pdf.saveFailed'), description: errorMessage(error) }),
            },
          );
        }}
      />
    </div>
  );
}
