import { InfoIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { BuilderStatus } from '../lib/status';
import type { BuildersController } from '../use-builders';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import '../builders.css';

interface BuilderFrameProps {
  title: string;
  fileName: string;
  controller: BuildersController;
  steps: readonly string[];
  step: number;
  onStepChange: (step: number) => void;
  status: BuilderStatus | null;
  /** There are edits to lose: closing asks first. */
  dirty: boolean;
  canSubmit: boolean;
  submitLabel: string;
  onSubmit: () => void;
  /** Cmd/Ctrl+Enter from any step (may be incomplete: the builder decides where to go). */
  onShortcut: () => void;
  children: ReactNode;
}

/**
 * Three-step builder dialog with a fixed size: steps scroll or swap inside the body, messages have a
 * reserved footer line and the primary button never moves, so nothing shifts while editing.
 */
export function BuilderFrame({ title, fileName, controller, steps, step, onStepChange, status, dirty, canSubmit, submitLabel, onSubmit, onShortcut, children }: BuilderFrameProps) {
  const { t } = useTranslation();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const last = step === steps.length - 1;
  const requestClose = () => (dirty ? setConfirmDiscard(true) : controller.cancel());

  return (
    <TooltipProvider delayDuration={300}>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          showCloseButton={false}
          className="flex h-[min(32rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[46rem]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            controller.restoreFocus();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              onShortcut();
            }
          }}
        >
          <div className="flex h-12 shrink-0 items-center gap-3 border-b pr-2 pl-4">
            <DialogTitle className="min-w-0 flex-1 truncate text-sm">{title}</DialogTitle>
            <DialogDescription className="sr-only">{t('builders.fileContext', { name: fileName })}</DialogDescription>
            <ol aria-label={t('builders.steps')} className="flex shrink-0 items-center gap-1">
              {steps.map((name, index) => (
                <li key={name}>
                  <button
                    type="button"
                    aria-current={index === step ? 'step' : undefined}
                    onClick={() => onStepChange(index)}
                    className={cn(
                      'flex h-7 items-center gap-1.5 px-2 text-[13px] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground',
                      index === step && 'bg-muted text-foreground',
                    )}
                  >
                    <span className="tabular-nums">{index + 1}</span>
                    <span className={cn(index !== step && 'max-sm:sr-only')}>{name}</span>
                  </button>
                </li>
              ))}
            </ol>
            <IconButton label={t('common.close')} onClick={requestClose}>
              <XIcon />
            </IconButton>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          <div className="flex h-14 shrink-0 items-center gap-2 border-t px-4">
            <StatusLine status={status} />
            {step === 0 ? (
              <Button type="button" variant="ghost" onClick={requestClose}>
                {t('common.cancel')}
              </Button>
            ) : (
              <Button type="button" variant="ghost" onClick={() => onStepChange(step - 1)}>
                {t('builders.back')}
              </Button>
            )}
            <Button
              type="button"
              className="w-28"
              disabled={last && !canSubmit}
              onClick={(event) => {
                if (!last) onStepChange(step + 1);
                // The second click of a double click on "Next" must not insert.
                else if (event.detail <= 1) onSubmit();
              }}
            >
              {last ? submitLabel : t('builders.next')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <DiscardChangesDialog open={confirmDiscard} onOpenChange={setConfirmDiscard} onDiscard={controller.cancel} />
    </TooltipProvider>
  );
}

const TONE = { error: 'text-error', warning: 'text-warning', info: 'text-muted-foreground' } as const;

function StatusLine({ status }: { status: BuilderStatus | null }) {
  const [done, setDone] = useState<string | null>(null);
  const Icon = status?.tone === 'info' ? InfoIcon : TriangleAlertIcon;
  const action = status?.action;
  return (
    <div aria-live="polite" className="relative flex h-8 min-w-0 flex-1 items-center gap-2">
      {status && (
        <>
          <Icon aria-hidden className={cn('size-4 shrink-0', TONE[status.tone])} />
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className="min-w-0 truncate text-left text-[13px] text-muted-foreground">
                {status.text}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="whitespace-pre-line">
              {status.detail ?? status.text}
            </TooltipContent>
          </Tooltip>
          {status.detail && <span className="sr-only">{status.detail}</span>}
          {action && (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="px-0"
              aria-label={done === status.text ? undefined : action.name}
              onClick={() => {
                action.run();
                if (action.doneLabel) setDone(status.text);
              }}
            >
              {action.doneLabel && done === status.text ? action.doneLabel : action.label}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
