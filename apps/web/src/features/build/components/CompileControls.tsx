import { CheckIcon, PlayIcon, SquareIcon } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { cn } from '@/lib/utils';
import type { BuildController } from '../use-build-controller';
import { compileState, useBuildSummary, useBuildWarnings, type CompileState } from '../use-compile-state';
import { AutoBuildIcon } from './AutoBuildIcon';
import './compile.css';

const FRAME: Record<CompileState, string> = { ok: 'var(--border)', warn: 'var(--border)', stale: 'transparent', busy: 'var(--border)', error: 'var(--error)' };
const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring';
const BADGE = 'compile-swap absolute grid size-3.5 place-items-center rounded-full text-white ring-2 ring-background';

function CompileButton({ controller, state, summary }: { controller: BuildController; state: CompileState; summary: string }) {
  const { t } = useTranslation();
  const { status, canceling } = controller;
  const busy = state === 'busy';
  const label = busy ? (status.canCancel ? t('build.toolbar.cancel') : t('build.toolbar.building')) : t('build.toolbar.build');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-busy={busy || undefined}
          aria-disabled={(busy && (!status.canCancel || canceling)) || undefined}
          onClick={() => {
            if (!busy) controller.requestBuild();
            else if (status.canCancel && !canceling) controller.cancel();
          }}
          className={cn(
            'relative grid size-8 shrink-0 place-items-center transition-transform duration-150 ease-out active:scale-[0.96]',
            FOCUS,
            state === 'stale' ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'text-foreground hover:bg-muted',
            state === 'error' && 'text-error',
          )}
        >
          {/* The frame carries the state; while building a dash travels around it. */}
          <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox="0 0 32 32">
            <rect x="0.5" y="0.5" width="31" height="31" fill="none" stroke={FRAME[state]} />
            {busy && <rect className="compile-trace" x="0.5" y="0.5" width="31" height="31" fill="none" stroke="var(--foreground)" strokeWidth="1.5" pathLength={100} />}
          </svg>
          <span key={busy ? 'stop' : 'play'} className="compile-swap grid place-items-center">
            {busy ? <SquareIcon aria-hidden className="size-3 fill-current" /> : <PlayIcon aria-hidden strokeWidth={1.5} className="size-4 translate-x-px" />}
          </span>
          {state === 'ok' && (
            <span key="ok" aria-hidden className={cn(BADGE, '-right-1 -bottom-1 bg-success')}>
              <CheckIcon strokeWidth={3} className="size-2.5" />
            </span>
          )}
          {(state === 'warn' || state === 'error') && (
            <span key={state} aria-hidden className={cn(BADGE, '-right-1 -bottom-1 text-[10px] font-bold', state === 'warn' ? 'bg-warning' : 'bg-error')}>
              !
            </span>
          )}
          {controller.autoBuild && (
            <span key="auto" aria-hidden className={cn(BADGE, '-top-1 -left-1 bg-foreground text-background')}>
              <AutoBuildIcon strokeWidth={2.5} className="size-2.5" />
            </span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent className="flex flex-col items-start gap-0.5">
        <span className="flex items-center gap-1.5">
          {label}
          {!busy && <Kbd>{SHORTCUT_LABELS.build()}</Kbd>}
        </span>
        <span className="opacity-70 tabular-nums">
          {summary}
          {controller.autoBuild ? ` · ${t('build.toolbar.autoOnShort')}` : ''}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function AutoBuildToggle({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const on = controller.autoBuild;
  const hintId = useId();
  const hint = !controller.project.trusted ? t('build.toolbar.autoUntrusted') : on ? t('build.toolbar.autoOnHint') : t('build.toolbar.autoOffHint');
  return (
    <Tooltip>
      <span id={hintId} className="sr-only">
        {hint}
      </span>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t('build.toolbar.autoBuild')}
          aria-pressed={on}
          aria-describedby={hintId}
          disabled={controller.autoBuildPending}
          onClick={() => controller.setAutoBuild(!on)}
          className={cn(
            'grid size-8 shrink-0 place-items-center transition-transform duration-150 ease-out active:scale-[0.96] disabled:opacity-60',
            FOCUS,
            on ? 'bg-foreground text-background hover:bg-foreground/90' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          <AutoBuildIcon aria-hidden strokeWidth={on ? 1.75 : 1.5} className="size-[18px]" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="flex max-w-60 flex-col items-start gap-0.5">
        <span>
          {t('build.toolbar.autoBuild')}: {on ? t('build.toolbar.autoOn') : t('build.toolbar.autoOff')}
        </span>
        <span className="opacity-70">{hint}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Top-bar compiler group (chosen "Tarjetas"): ring compile button + automatic build toggle.
 * The phase stays in the accessible name of the group's live status for screen readers and tests.
 */
export function CompileControls({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const warnings = useBuildWarnings(controller.project.id);
  const state = compileState(controller.status, controller.starting, warnings);
  const summary = useBuildSummary(controller.status);
  return (
    <div role="group" aria-label={t('workspace.toolbar.compiler')} className="flex items-center gap-1">
      <span role="status" className="sr-only">
        {summary}
      </span>
      <CompileButton controller={controller} state={state} summary={summary} />
      <AutoBuildToggle controller={controller} />
    </div>
  );
}
