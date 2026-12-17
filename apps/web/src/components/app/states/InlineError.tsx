import { isApiError } from '@latexws/api-client';
import { ChevronDownIcon, CircleAlertIcon, RotateCwIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';

/**
 * Inline error (chosen "En línea" for side panels): takes the place of the content, one line of
 * cause, Retry, and the technical detail folded away (grid-rows animation, never a pop).
 */
export function InlineError({ title, error, onRetry, retrying = false, className }: { title: string; error: unknown; onRetry?: () => void; retrying?: boolean; className?: string }) {
  const { t } = useTranslation();
  const message = useErrorMessage()(error);
  const [open, setOpen] = useState(false);
  const requestId = isApiError(error) ? error.requestId : null;
  const detail = [error instanceof Error ? `${error.name}: ${error.message}` : String(error), requestId && t('common.requestId', { id: requestId })].filter(Boolean).join('\n');
  return (
    <div role="alert" className={cn('flex gap-2.5 border-b border-border bg-error/[0.04] p-3 text-[13px]', className)}>
      <CircleAlertIcon aria-hidden strokeWidth={1.5} className="mt-0.5 size-4 shrink-0 text-error" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-balance">{title}</p>
        <p className="mt-0.5 text-[12px] text-pretty text-muted-foreground">{message}</p>
        <div className="mt-2.5 flex items-center gap-2">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={retrying}
              className="inline-flex h-7 items-center gap-1.5 border border-border bg-background px-2.5 text-[12px] font-medium outline-none transition-transform duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring active:scale-[0.96] disabled:opacity-60"
            >
              <RotateCwIcon aria-hidden strokeWidth={1.5} className={cn('size-3.5', retrying && 'animate-spin motion-reduce:animate-none')} />
              {retrying ? t('states.retrying') : t('common.retry')}
            </button>
          )}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="inline-flex h-7 items-center gap-1 px-1.5 text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {t('states.details')}
            <ChevronDownIcon aria-hidden strokeWidth={1.5} className={cn('size-3.5 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]', open && 'rotate-180')} />
          </button>
        </div>
        <div className={cn('grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
          <pre inert={!open} className="overflow-hidden font-mono text-[11px] leading-5 whitespace-pre-wrap text-muted-foreground">
            <span className="mt-2 block border-l-2 border-border pl-2.5">{detail}</span>
          </pre>
        </div>
      </div>
    </div>
  );
}
