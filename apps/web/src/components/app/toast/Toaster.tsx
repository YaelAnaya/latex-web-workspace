import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon, XIcon, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { TOAST_TONES, useToastStore, type Toast, type ToastTone } from './toast-store';
import './toast.css';

const ICON: Record<ToastTone, LucideIcon> = {
  [TOAST_TONES.SUCCESS]: CircleCheckIcon,
  [TOAST_TONES.WARNING]: TriangleAlertIcon,
  [TOAST_TONES.ERROR]: CircleAlertIcon,
  [TOAST_TONES.INFO]: InfoIcon,
};
const COLOR: Record<ToastTone, string> = {
  [TOAST_TONES.SUCCESS]: 'text-success',
  [TOAST_TONES.WARNING]: 'text-warning',
  [TOAST_TONES.ERROR]: 'text-error',
  [TOAST_TONES.INFO]: 'text-muted-foreground',
};
/** Errors stay until dismissed; the rest leave on their own (paused while hovered or focused). */
const DURATION: Record<ToastTone, number | null> = {
  [TOAST_TONES.SUCCESS]: 2500,
  [TOAST_TONES.INFO]: 2500,
  [TOAST_TONES.WARNING]: 6000,
  [TOAST_TONES.ERROR]: null,
};
const EXIT_MS = 150;

function ToastCard({ toast }: { toast: Toast }) {
  const { t } = useTranslation();
  const dismiss = useToastStore((s) => s.dismiss);
  const [leaving, setLeaving] = useState(false);
  const [held, setHeld] = useState(false);
  const leave = useCallback(() => {
    setLeaving(true);
    window.setTimeout(() => dismiss(toast.id), EXIT_MS);
  }, [dismiss, toast.id]);

  useEffect(() => {
    const ms = DURATION[toast.tone];
    if (ms === null || held) return;
    const id = window.setTimeout(leave, ms);
    return () => window.clearTimeout(id);
  }, [toast.tone, held, leave]);

  const Icon = ICON[toast.tone];
  return (
    <div
      role={toast.tone === TOAST_TONES.ERROR || toast.tone === TOAST_TONES.WARNING ? 'alert' : 'status'}
      data-leaving={leaving || undefined}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="toast-card pointer-events-auto w-80 border border-border bg-background p-3 text-[13px] shadow-[0_12px_32px_rgb(0_0_0/0.12),0_2px_6px_rgb(0_0_0/0.05)]"
    >
      <div className="flex gap-2.5">
        <Icon aria-hidden strokeWidth={1.5} className={cn('mt-0.5 size-4 shrink-0', COLOR[toast.tone])} />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-balance">{toast.title}</p>
          {toast.description && <p className="mt-0.5 text-[12px] text-pretty text-muted-foreground tabular-nums">{toast.description}</p>}
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action?.run();
                leave();
              }}
              className="mt-2 inline-flex h-7 items-center border border-border px-2.5 text-[12px] font-medium outline-none transition-transform duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring active:scale-[0.96]"
            >
              {toast.action.label}
            </button>
          )}
        </div>
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={leave}
          className="-mt-1 -mr-1 grid size-6 shrink-0 place-items-center text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          <XIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Card toasts, bottom-right, stacked above the PDF zoom controls and the status bar
 * (newest at the bottom). Mount once per screen that emits toasts.
 */
export function Toaster() {
  const { t } = useTranslation();
  const toasts = useToastStore((s) => s.toasts);
  const clear = useToastStore((s) => s.clear);
  // Toasts belong to the screen that raised them.
  useEffect(() => clear, [clear]);
  return (
    <div role="region" aria-label={t('toasts.label')} className="pointer-events-none fixed right-4 bottom-24 z-50 flex flex-col items-end gap-2">
      {toasts.map((item) => (
        <ToastCard key={item.id} toast={item} />
      ))}
    </div>
  );
}
