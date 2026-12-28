import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { EQUATION_MODE, type EquationMode } from '../lib/latex';
import { drawHoles } from '../lib/templates';
import type { EquationDraftState } from '../use-equation-draft';
import { Formula } from './Formula';

const MODES: readonly EquationMode[] = [EQUATION_MODE.INLINE, EQUATION_MODE.DISPLAY, EQUATION_MODE.EQUATION];

/** Where the formula goes, each option drawn with the formula itself. */
export function PlacementStep({ draft }: { draft: EquationDraftState }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div role="radiogroup" aria-label={t('builders.equation.steps.placement')} className="grid min-h-0 flex-1 grid-rows-3 gap-2">
        {MODES.map((mode) => (
          <label
            key={mode}
            className={cn(
              'relative grid min-h-0 cursor-pointer grid-cols-[6.5rem_minmax(0,1fr)] items-center border has-focus-visible:outline-2 has-focus-visible:outline-ring',
              draft.mode === mode ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
            )}
          >
            <span className="px-4 text-[13px] font-medium">
              <input type="radio" name={`${id}-mode`} className="sr-only" checked={draft.mode === mode} onChange={() => draft.setMode(mode)} />
              {t(`builders.equation.mode.${mode}`)}
            </span>
            <PlacementSketch mode={mode} latex={draft.latex} />
          </label>
        ))}
      </div>
      {/* Always takes its space: choosing "Numbered" moves nothing. */}
      <div className={cn('flex h-8 shrink-0 items-center gap-3', draft.mode !== EQUATION_MODE.EQUATION && 'invisible')}>
        <label htmlFor={`${id}-label`} className="text-[13px] font-medium">
          {t('builders.equation.labelField')}
        </label>
        <Input
          id={`${id}-label`}
          value={draft.label}
          onChange={(event) => draft.setLabel(event.target.value)}
          placeholder={t('builders.equation.labelPlaceholder')}
          aria-invalid={draft.labelInvalid}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 max-w-64 flex-1 font-mono"
        />
      </div>
    </div>
  );
}

const TextLine = ({ className }: { className: string }) => <span className={cn('h-1.5 bg-muted-foreground/20', className)} />;

function PlacementSketch({ mode, latex }: { mode: EquationMode; latex: string }) {
  const inline = mode === EQUATION_MODE.INLINE;
  const formula = <Formula latex={drawHoles(latex)} display={!inline} />;
  return (
    <span aria-hidden className="flex h-full min-w-0 flex-col justify-center gap-2 overflow-hidden border-l bg-background px-4 text-[14px]">
      <TextLine className="w-full shrink-0" />
      {inline ? (
        <span className="flex min-w-0 items-center gap-2">
          <TextLine className="w-16 shrink-0" />
          <span className="min-w-0 overflow-hidden whitespace-nowrap">{formula}</span>
          <TextLine className="min-w-8 flex-1" />
        </span>
      ) : (
        <span className="flex min-w-0 items-center">
          <span className="w-8 shrink-0" />
          <span className="min-w-0 flex-1 overflow-hidden text-center whitespace-nowrap">{formula}</span>
          <span className="w-8 shrink-0 text-right font-serif">{mode === EQUATION_MODE.EQUATION && '(1)'}</span>
        </span>
      )}
    </span>
  );
}
