import { CircleAlertIcon, RotateCwIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import './states.css';

/**
 * Chosen "Aviso" (tables and PDF): the last good content stays, an amber chip marks it as stale and
 * a toast offers Retry and Details. Dismissing hides the toast; the chip reopens it.
 */
export function StaleChip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-6 shrink-0 items-center gap-1.5 border border-warning/40 bg-warning/10 px-2 text-[12px] text-warning outline-none hover:bg-warning/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
    >
      <span aria-hidden className="size-1.5 rounded-full bg-warning" />
      {label}
    </button>
  );
}

const btn =
  'inline-flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[12px] font-medium outline-none transition-transform duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring active:scale-[0.96] disabled:opacity-60';

export function StaleToast({
  title,
  description,
  retryLabel,
  onRetry,
  retrying = false,
  detailsLabel,
  details,
  onDetails,
  onClose,
  className,
}: {
  title: string;
  description: string;
  retryLabel?: string;
  onRetry?: () => void;
  retrying?: boolean;
  detailsLabel?: string;
  /** Technical detail shown in place by "Details" (folded by default). */
  details?: string;
  /** Instead of inline details: an action (e.g. open the Problems tab). */
  onDetails?: () => void;
  onClose: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div
      role="alert"
      className={cn(
        'state-toast-in pointer-events-auto absolute z-30 w-80 border border-border bg-background p-3 text-[13px] shadow-[0_12px_32px_rgb(0_0_0/0.12),0_2px_6px_rgb(0_0_0/0.05)]',
        className ?? 'right-4 bottom-4',
      )}
    >
      <div className="flex gap-2.5">
        <CircleAlertIcon aria-hidden strokeWidth={1.5} className="mt-0.5 size-4 shrink-0 text-error" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-balance">{title}</p>
          <p className="mt-0.5 text-[12px] text-pretty text-muted-foreground">{description}</p>
          <div className="mt-2.5 flex gap-1.5">
            {onRetry && (
              <button type="button" onClick={onRetry} disabled={retrying} className={cn(btn, 'bg-foreground text-background hover:bg-foreground/90')}>
                <RotateCwIcon aria-hidden strokeWidth={1.5} className={cn('size-3.5', retrying && 'animate-spin motion-reduce:animate-none')} />
                {retrying ? t('states.retrying') : (retryLabel ?? t('common.retry'))}
              </button>
            )}
            {(onDetails || details) && (
              <button type="button" aria-expanded={details ? open : undefined} onClick={onDetails ?? (() => setOpen((o) => !o))} className={cn(btn, 'border border-border bg-background hover:bg-muted')}>
                {detailsLabel ?? t('states.details')}
              </button>
            )}
          </div>
          {details && (
            <div className={cn('grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
              <pre inert={!open} className="overflow-hidden font-mono text-[11px] leading-5 whitespace-pre-wrap text-muted-foreground">
                <span className="mt-2 block border-l-2 border-border pl-2.5">{details}</span>
              </pre>
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label={t('states.dismiss')}
          onClick={onClose}
          className="grid size-6 shrink-0 place-items-center text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <XIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
