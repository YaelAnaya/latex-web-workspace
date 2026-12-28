/**
 * Temporary PDFs of the library (ADR-0014): the user downloads the articles, drops them here and
 * confirms which reference each belongs to. A DOI or a citation key preselects it; a matching title
 * is only offered.
 */
import { CheckIcon, FileTextIcon, FileUpIcon, LoaderCircleIcon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { Reference } from '@/lib/api-contract';
import { formatSize } from '@/lib/format';
import { useClearReferenceFiles, useSaveReferenceFile } from '../api';
import { matchPdf } from '../lib/pdf-match';
import { readPdfText } from '../lib/pdf-text';
import { isPdf } from '../lib/reference-file';
import { useLibraryErrorMessage } from '../use-library-error';

const STROKE = 1.5;

interface Row {
  id: string;
  file: File;
  /** null while the PDF is being read. */
  text: string | null;
  /** What the user picked; undefined follows the match. */
  choice?: string;
  saved?: boolean;
  error?: string;
}

const newRow = (file: File): Row => ({ id: crypto.randomUUID(), file, text: null });

export function PdfFilesDialog({ references, initialFiles, onClose }: { references: readonly Reference[]; initialFiles: readonly File[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [rows, setRows] = useState<Row[]>(() => initialFiles.map(newRow));
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const reading = useRef(new Set<string>());
  const save = useSaveReferenceFile();
  const clear = useClearReferenceFiles();
  const errorMessage = useLibraryErrorMessage();
  const update = (id: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  // One at a time: each PDF is held in memory while it is read.
  const next = rows.find((r) => r.text === null);
  useEffect(() => {
    if (!next || reading.current.has(next.id)) return;
    reading.current.add(next.id);
    void readPdfText(next.file).then((text) => update(next.id, { text }));
  }, [next]);

  const items = useMemo(
    () =>
      rows.map((row) => {
        const match = row.text === null ? null : matchPdf(row.file.name, row.text, references);
        const referenceId = row.choice ?? (match && match.by !== 'title' ? match.referenceId : '');
        const suggested = match?.by === 'title' && !referenceId ? references.find((r) => r.id === match.referenceId) : undefined;
        return { row, match, referenceId, suggested, target: references.find((r) => r.id === referenceId) };
      }),
    [rows, references],
  );
  const waiting = items.filter((i) => i.target && !i.row.saved);
  const repeated = new Set(items.map((i) => i.referenceId).filter((id, at, all) => id && all.indexOf(id) !== at));
  const stored = references.filter((r) => r.file);
  const storedBytes = stored.reduce((sum, r) => sum + (r.file?.sizeBytes ?? 0), 0);

  const add = (files: FileList | null) => {
    const pdfs = [...(files ?? [])].filter(isPdf);
    if (pdfs.length > 0) setRows((all) => [...all, ...pdfs.map(newRow)]);
  };
  const run = async () => {
    setSaving(true);
    let count = 0;
    for (const { row, referenceId } of waiting) {
      try {
        await save.mutateAsync({ referenceId, file: row.file });
        update(row.id, { saved: true, error: undefined, choice: referenceId });
        count += 1;
      } catch (error) {
        update(row.id, { error: errorMessage(error) });
      }
    }
    setSaving(false);
    if (count > 0) toast({ tone: 'success', title: t('views.library.pdf.saved', { count }) });
    if (count === waiting.length && items.every((i) => i.row.saved || i.target)) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-8rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-3 sm:max-w-[640px]"
        // Focus the dialog itself: its first control only takes a file off the list, and would show its tooltip.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!saving) add(e.dataTransfer.files);
        }}
      >
        <DialogTitle>{t('views.library.pdf.title')}</DialogTitle>
        <DialogDescription className="text-[13px] text-pretty">{t('views.library.pdf.description')}</DialogDescription>
        <div className="min-h-0 overflow-y-auto">
          {items.length > 0 && (
            <ul aria-label={t('views.library.pdf.files')} className="flex flex-col">
              {items.map(({ row, match, referenceId, suggested, target }) => (
                <li key={row.id} className="flex flex-col gap-1.5 border-t border-border py-2.5">
                  <div className="flex items-center gap-2">
                    <FileTextIcon aria-hidden strokeWidth={STROKE} className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-[13px]" title={row.file.name}>
                      {row.file.name}
                    </span>
                    <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">{formatSize(row.file.size, i18n.language)}</span>
                    {row.saved ? (
                      <CheckIcon aria-label={t('views.library.pdf.rowSaved')} strokeWidth={STROKE} className="size-4 shrink-0" />
                    ) : (
                      <IconButton label={t('views.library.pdf.skip', { name: row.file.name })} disabled={saving} onClick={() => setRows((all) => all.filter((r) => r.id !== row.id))}>
                        <XIcon strokeWidth={STROKE} />
                      </IconButton>
                    )}
                  </div>
                  {row.text === null ? (
                    <p className="flex items-center gap-1.5 pl-6 text-[12px] text-muted-foreground">
                      <LoaderCircleIcon aria-hidden strokeWidth={STROKE} className="size-3.5 animate-spin" />
                      {t('views.library.pdf.reading')}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1 pl-6">
                      <select
                        aria-label={t('views.library.pdf.reference', { name: row.file.name })}
                        value={referenceId}
                        disabled={saving || row.saved}
                        onChange={(e) => update(row.id, { choice: e.target.value, error: undefined })}
                        className="h-8 w-full min-w-0 border border-border bg-background px-2 text-[13px] outline-none focus-visible:border-ring disabled:opacity-60"
                      >
                        <option value="">{t('views.library.pdf.choose')}</option>
                        {references.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.title ? `${r.citekey}: ${r.title}` : r.citekey}
                          </option>
                        ))}
                      </select>
                      {suggested && (
                        <p className="text-[12px] text-muted-foreground">
                          {t('views.library.pdf.suggested', { key: suggested.citekey })}{' '}
                          <button type="button" className="text-primary hover:underline" onClick={() => update(row.id, { choice: suggested.id })}>
                            {t('views.library.pdf.useSuggestion')}
                          </button>
                        </p>
                      )}
                      {!row.saved && target && match && match.referenceId === referenceId && match.by !== 'title' && <p className="text-[12px] text-muted-foreground">{t(`views.library.pdf.by.${match.by}`)}</p>}
                      {!row.saved && target?.file && <p className="text-[12px] text-muted-foreground">{t('views.library.pdf.replaces')}</p>}
                      {repeated.has(referenceId) && <p className="text-[12px] text-error">{t('views.library.pdf.repeated')}</p>}
                      {row.error && (
                        <p role="alert" className="text-[12px] text-error">
                          {row.error}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => inputRef.current?.click()}
            className="mt-1 flex w-full items-center justify-center gap-2 border border-dashed border-border px-4 py-5 text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring"
          >
            <FileUpIcon aria-hidden strokeWidth={STROKE} className="size-4" />
            {t('views.library.pdf.drop')}
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept="application/pdf,.pdf"
            className="sr-only"
            tabIndex={-1}
            aria-label={t('views.library.pdf.drop')}
            onChange={(e) => {
              add(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
        <div className="flex min-h-8 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-muted-foreground">
            {stored.length > 0 && (
              <>
                <span className="truncate">{t('views.library.pdf.stored', { count: stored.length, size: formatSize(storedBytes, i18n.language) })}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-error hover:text-error"
                  disabled={saving || clear.isPending}
                  onBlur={() => setConfirmClear(false)}
                  onClick={() => {
                    if (!confirmClear) return setConfirmClear(true);
                    setConfirmClear(false);
                    clear.mutate(undefined, { onError: (error) => toast({ tone: 'error', title: t('views.library.pdf.removeFailed'), description: errorMessage(error) }) });
                  }}
                >
                  {t(confirmClear ? 'views.library.pdf.clearConfirm' : 'views.library.pdf.clear')}
                </Button>
              </>
            )}
          </div>
          <Button type="button" disabled={saving || waiting.length === 0 || repeated.size > 0} onClick={() => void run()}>
            {saving && <LoaderCircleIcon aria-hidden data-icon="inline-start" className="animate-spin" />}
            {t('views.library.pdf.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
