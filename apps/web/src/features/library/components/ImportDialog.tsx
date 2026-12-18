import type { TFunction } from 'i18next';
import { ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, FileUpIcon, TriangleAlertIcon } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ImportItem, ImportPreview, ImportResolution, ImportResult, ImportWarning } from '@/lib/api-contract';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useImportLibrary, usePreviewImport } from '../api';
import { useLibraryErrorMessage } from '../use-library-error';

const STROKE = 1.5;
/** The API's limit (`IMPORT_MAX_BYTES`): checked here first so a huge paste fails fast. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

type Step = { kind: 'input' } | { kind: 'review'; preview: ImportPreview } | { kind: 'done'; result: ImportResult };

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/** The file as UTF-8 text (FileReader: also available where `Blob.text()` is not, e.g. jsdom). */
function readText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file, 'utf-8');
  });
}

/** A conflict the user can resolve: it names the library reference it would replace. */
const resolvable = (item: ImportItem) => item.status === 'conflict' && !!item.existingId;

function formatSize(bytes: number, language: string): string {
  if (bytes < 1024) return `${formatNumber(bytes, language)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(Math.round(bytes / 102.4) / 10, language)} KB`;
  return `${formatNumber(Math.round(bytes / (1024 * 102.4)) / 10, language)} MB`;
}

/**
 * Import BibTeX into the library: paste or upload → preview (new / identical / conflict, each
 * conflict skip or replace) → apply in one all-or-nothing request → result.
 */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>({ kind: 'input' });
  const [text, setText] = useState('');
  const [resolutions, setResolutions] = useState<Record<string, ImportResolution>>({});
  const preview = usePreviewImport();
  const apply = useImportLibrary();

  const review = () => {
    preview.mutate(text, {
      onSuccess: (result) => {
        setResolutions(Object.fromEntries(result.items.filter(resolvable).map((i) => [i.citekey, 'skip' as const])));
        setStep({ kind: 'review', preview: result });
      },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{step.kind === 'done' ? t('views.library.import.doneTitle') : t('views.library.import.title')}</DialogTitle>
          {step.kind !== 'done' && <DialogDescription>{t('views.library.import.description')}</DialogDescription>}
        </DialogHeader>
        {step.kind === 'input' && (
          <InputStep
            text={text}
            onText={(next) => {
              preview.reset();
              setText(next);
            }}
            error={preview.error}
            pending={preview.isPending}
            onReview={review}
            onCancel={onClose}
          />
        )}
        {step.kind === 'review' && (
          <ReviewStep
            preview={step.preview}
            resolutions={resolutions}
            onResolve={(key, value) => setResolutions((r) => ({ ...r, [key]: value }))}
            onResolveAll={(value) => setResolutions((r) => Object.fromEntries(Object.keys(r).map((k) => [k, value])))}
            error={apply.error}
            pending={apply.isPending}
            onBack={() => {
              apply.reset();
              setStep({ kind: 'input' });
            }}
            onApply={() => apply.mutate({ bibtex: text, resolutions }, { onSuccess: (result) => setStep({ kind: 'done', result }) })}
          />
        )}
        {step.kind === 'done' && <DoneStep result={step.result} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function InputStep({ text, onText, error, pending, onReview, onCancel }: { text: string; onText: (t: string) => void; error: unknown; pending: boolean; onReview: () => void; onCancel: () => void }) {
  const { t, i18n } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const fileRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [readError, setReadError] = useState(false);
  const bytes = useMemo(() => utf8Bytes(text), [text]);
  const tooLarge = bytes > IMPORT_MAX_BYTES;

  const load = async (picked: File | undefined) => {
    if (!picked) return;
    setReadError(false);
    if (picked.size > IMPORT_MAX_BYTES) {
      setFile({ name: picked.name, size: picked.size });
      onText('');
      setReadError(false);
      return;
    }
    try {
      onText((await readText(picked)).replace(/^\uFEFF/, ''));
      setFile({ name: picked.name, size: picked.size });
    } catch {
      setReadError(true);
    }
  };
  const fileTooLarge = file !== null && file.size > IMPORT_MAX_BYTES;
  const message = tooLarge || fileTooLarge ? t('views.library.import.tooLarge') : readError ? t('views.library.import.readFailed') : error ? errorMessage(error) : null;

  return (
    <form
      className="flex min-h-0 flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !tooLarge && !pending) onReview();
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${id}-text`} className="text-[13px] font-medium">
          {t('views.library.import.bibtex')}
        </label>
        <span className="flex min-w-0 items-center gap-2 text-[12px] text-muted-foreground">
          {file && <span className="truncate">{t('views.library.import.fileLoaded', { name: file.name, size: formatSize(file.size, i18n.language) })}</span>}
          <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
            <FileUpIcon data-icon="inline-start" strokeWidth={STROKE} />
            {t('views.library.import.chooseFile')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".bib,text/x-bibtex,text/plain"
            className="sr-only"
            tabIndex={-1}
            aria-label={t('views.library.import.chooseFile')}
            onChange={(e) => {
              void load(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </span>
      </div>
      <textarea
        id={`${id}-text`}
        autoFocus
        value={text}
        onChange={(e) => {
          setFile(null);
          onText(e.target.value);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const dropped = e.dataTransfer.files?.[0];
          if (!dropped) return;
          e.preventDefault();
          void load(dropped);
        }}
        spellCheck={false}
        placeholder={t('views.library.import.placeholder')}
        aria-invalid={message ? true : undefined}
        aria-describedby={`${id}-hint`}
        className="h-64 min-h-32 w-full resize-y border border-border bg-surface px-2.5 py-2 font-mono text-[12px] leading-[1.55] outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring aria-[invalid]:border-error"
      />
      <p id={`${id}-hint`} role={message ? 'alert' : undefined} className={cn('text-[12px] text-pretty', message ? 'text-error' : 'text-muted-foreground')}>
        {message ?? `${t('views.library.import.dropHint')} · ${formatSize(bytes, i18n.language)} / 5 MB`}
      </p>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={!text.trim() || tooLarge || pending}>
          {pending ? t('views.library.import.reviewing') : t('views.library.import.review')}
        </Button>
      </DialogFooter>
    </form>
  );
}

const STATUS_CLASS: Record<ImportItem['status'], string> = {
  new: 'border-primary/40 text-primary',
  identical: 'border-border text-muted-foreground',
  conflict: 'border-warning/50 text-warning',
};

function ReviewStep({
  preview,
  resolutions,
  onResolve,
  onResolveAll,
  error,
  pending,
  onBack,
  onApply,
}: {
  preview: ImportPreview;
  resolutions: Record<string, ImportResolution>;
  onResolve: (key: string, value: ImportResolution) => void;
  onResolveAll: (value: ImportResolution) => void;
  error: unknown;
  pending: boolean;
  onBack: () => void;
  onApply: () => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const [warningsOpen, setWarningsOpen] = useState(false);
  const count = (status: ImportItem['status']) => preview.items.filter((i) => i.status === status).length;
  const conflicts = preview.items.filter(resolvable);
  const replacing = Object.values(resolutions).filter((r) => r === 'replace').length;
  const toApply = count('new') + replacing;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]" aria-live="polite">
        <span className="font-medium text-primary">{t('views.library.import.summary.new', { count: count('new') })}</span>
        <span className="text-muted-foreground">{t('views.library.import.summary.identical', { count: count('identical') })}</span>
        <span className={cn(count('conflict') > 0 ? 'text-warning' : 'text-muted-foreground')}>{t('views.library.import.summary.conflict', { count: count('conflict') })}</span>
        {conflicts.length > 1 && (
          <span className="ml-auto flex gap-1">
            <Button type="button" size="xs" variant="ghost" onClick={() => onResolveAll('skip')}>
              {t('views.library.import.skipAll')}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => onResolveAll('replace')}>
              {t('views.library.import.replaceAll')}
            </Button>
          </span>
        )}
      </p>
      <ul aria-label={t('views.library.import.items')} className="min-h-0 flex-1 overflow-y-auto border border-border">
        {preview.items.map((item, index) => (
          <ItemRow key={`${item.citekey}:${index}`} item={item} resolution={resolutions[item.citekey]} onResolve={(value) => onResolve(item.citekey, value)} />
        ))}
      </ul>
      {preview.warnings.length > 0 && <Warnings warnings={preview.warnings} open={warningsOpen} onToggle={() => setWarningsOpen((o) => !o)} />}
      {error != null && (
        <p role="alert" className="text-[12px] text-error">
          {errorMessage(error)}
        </p>
      )}
      <p className="text-[12px] text-muted-foreground">{toApply === 0 ? t('views.library.import.nothing') : t('views.library.import.allOrNothing')}</p>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack} disabled={pending}>
          {t('views.library.import.back')}
        </Button>
        <Button type="button" onClick={onApply} disabled={toApply === 0 || pending}>
          {pending ? t('views.library.import.applying') : t('views.library.import.apply', { count: toApply })}
        </Button>
      </DialogFooter>
    </div>
  );
}

function ItemRow({ item, resolution, onResolve }: { item: ImportItem; resolution: ImportResolution | undefined; onResolve: (value: ImportResolution) => void }) {
  const { t } = useTranslation();
  const hint =
    item.status === 'identical'
      ? t('views.library.import.identicalHint')
      : item.status === 'conflict'
        ? item.existingId
          ? t(item.reason === 'doi' ? 'views.library.import.reason.doi' : 'views.library.import.reason.citekey')
          : t('views.library.import.reason.repeated')
        : null;
  return (
    <li className="flex min-h-10 items-center gap-3 border-b border-border/70 px-3 py-1.5 text-[13px] last:border-b-0">
      <span className={cn('w-20 shrink-0 border px-1.5 py-px text-center text-[11px]', STATUS_CLASS[item.status])}>{t(`views.library.import.status.${item.status}`)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-[12px] font-medium" title={item.citekey}>
          {item.citekey}
        </span>
        <span className="block truncate text-[12px] text-muted-foreground" title={item.title ?? undefined}>
          {hint ?? item.title ?? item.entryType}
        </span>
      </span>
      {resolvable(item) && resolution && <Resolution citekey={item.citekey} value={resolution} onChange={onResolve} />}
    </li>
  );
}

/** Skip / Replace as a two-option radiogroup of square segments. */
function Resolution({ citekey, value, onChange }: { citekey: string; value: ImportResolution; onChange: (value: ImportResolution) => void }) {
  const { t } = useTranslation();
  const options: ImportResolution[] = ['skip', 'replace'];
  return (
    <span
      role="radiogroup"
      aria-label={t('views.library.import.resolution', { key: citekey })}
      className="flex shrink-0 border border-border"
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const next = value === 'skip' ? 'replace' : 'skip';
        onChange(next);
        (e.currentTarget.querySelector(`[data-value="${next}"]`) as HTMLElement | null)?.focus();
      }}
    >
      {options.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          data-value={option}
          aria-checked={value === option}
          tabIndex={value === option ? 0 : -1}
          onClick={() => onChange(option)}
          className={cn(
            'h-6 px-2 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
            value === option ? (option === 'replace' ? 'bg-foreground text-background' : 'bg-muted text-foreground') : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t(`views.library.import.${option}`)}
        </button>
      ))}
    </span>
  );
}

function warningText(w: ImportWarning, t: TFunction): string {
  if (w.kind === 'malformed') return t('views.library.import.warning.malformed', { line: w.line ?? '?' });
  if (w.kind === 'invalid') return t('views.library.import.warning.invalid', { key: w.key ?? '' });
  return t('views.library.import.warning.duplicate-key', { key: w.key ?? '' });
}

function Warnings({ warnings, open, onToggle }: { warnings: readonly ImportWarning[]; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-1 text-[12px] text-warning outline-none focus-visible:underline">
        {open ? <ChevronDownIcon aria-hidden strokeWidth={STROKE} className="size-3.5" /> : <ChevronRightIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />}
        <TriangleAlertIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
        {t('views.library.import.warnings', { count: warnings.length })}
      </button>
      {open && (
        <ul className="mt-1 max-h-28 overflow-y-auto pl-5 text-[12px] text-muted-foreground">
          {warnings.map((w, i) => (
            <li key={i}>{warningText(w, t)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DoneStep({ result, onClose }: { result: ImportResult; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="flex items-start gap-2.5 text-[13px]">
        <CircleCheckIcon aria-hidden strokeWidth={STROKE} className="mt-0.5 size-4 shrink-0 text-success" />
        <span>
          {[
            t('views.library.import.created', { count: result.created }),
            t('views.library.import.replaced', { count: result.replaced }),
            t('views.library.import.skipped', { count: result.skipped }),
          ].join(' · ')}
        </span>
      </p>
      <DialogFooter>
        <Button type="button" autoFocus onClick={onClose}>
          {t('common.close')}
        </Button>
      </DialogFooter>
    </div>
  );
}
