import type { TFunction } from 'i18next';
import { ChevronDownIcon, ChevronRightIcon, TriangleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import type { ImportItem, ImportPreview, ImportResolution, ImportWarning } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { resolvable } from '../lib/import-draft';
import { useLibraryErrorMessage } from '../use-library-error';

const STROKE = 1.5;

const STATUS_CLASS: Record<ImportItem['status'], string> = {
  new: 'border-primary/40 text-primary',
  identical: 'border-border text-muted-foreground',
  conflict: 'border-warning/50 text-warning',
};

/** Wording of the review when it is not a plain import (moving a project's entries to the library). */
export interface ReviewLabels {
  back: string;
  apply: (count: number) => string;
  applying: string;
  /** Shown when nothing would be applied. */
  nothing: string;
  /** Shown otherwise, under the list. */
  note: string;
}

/**
 * What the BibTeX would do to the library, entry by entry, with skip / replace for each conflict.
 * `withIdentical` counts the entries the library already has as applied too: a move uses them in
 * the project even though the library does not change.
 */
export function ReviewStep({
  preview,
  resolutions,
  onResolve,
  onResolveAll,
  error,
  pending,
  onBack,
  onApply,
  labels,
  withIdentical = false,
}: {
  preview: ImportPreview;
  resolutions: Record<string, ImportResolution>;
  onResolve: (key: string, value: ImportResolution) => void;
  onResolveAll: (value: ImportResolution) => void;
  /** A message, or an API error to be worded. */
  error: unknown;
  pending: boolean;
  onBack: () => void;
  onApply: () => void;
  labels?: ReviewLabels;
  withIdentical?: boolean;
}) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const [warningsOpen, setWarningsOpen] = useState(false);
  const count = (status: ImportItem['status']) => preview.items.filter((i) => i.status === status).length;
  const conflicts = preview.items.filter(resolvable);
  const replacing = Object.values(resolutions).filter((r) => r === 'replace').length;
  const toApply = count('new') + replacing + (withIdentical ? count('identical') : 0);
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
        <p role="alert" className="text-[12px] text-pretty text-error">
          {typeof error === 'string' ? error : errorMessage(error)}
        </p>
      )}
      <p className="text-[12px] text-pretty text-muted-foreground">
        {toApply === 0 ? (labels?.nothing ?? t('views.library.import.nothing')) : (labels?.note ?? t('views.library.import.allOrNothing'))}
      </p>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack} disabled={pending}>
          {labels?.back ?? t('views.library.import.back')}
        </Button>
        <Button type="button" onClick={onApply} disabled={toApply === 0 || pending}>
          {pending ? (labels?.applying ?? t('views.library.import.applying')) : (labels?.apply(toApply) ?? t('views.library.import.apply', { count: toApply }))}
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
export function Resolution({ citekey, value, onChange }: { citekey: string; value: ImportResolution; onChange: (value: ImportResolution) => void }) {
  const { t } = useTranslation();
  const options: ImportResolution[] = ['skip', 'replace'];
  return (
    <span
      role="radiogroup"
      aria-label={t('views.library.import.resolution', { key: citekey })}
      className="inline-flex shrink-0 border border-border"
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
