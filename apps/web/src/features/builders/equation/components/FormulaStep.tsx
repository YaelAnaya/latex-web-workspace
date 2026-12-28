import { CodeIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/ui/spinner';
import { Toggle } from '@/components/ui/toggle';
import { useMathLive } from '../lib/use-mathlive';
import type { EquationDraftState } from '../use-equation-draft';
import { MathInput, type MathInputHandle } from './MathInput';
import { SymbolPicker } from './SymbolPicker';

/** The formula, visually or as LaTeX, over a fixed strip of symbols. */
export function FormulaStep({ draft }: { draft: EquationDraftState }) {
  const { t } = useTranslation();
  const mathlive = useMathLive();
  const [codeChosen, setCodeChosen] = useState(false);
  const field = useRef<MathInputHandle>(null);
  const showCode = codeChosen || mathlive.isError;

  return (
    <>
      {showCode ? (
        <textarea
          autoFocus
          aria-label={t('builders.equation.latexField')}
          value={draft.latex}
          onChange={(event) => draft.setLatex(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="min-h-0 flex-1 resize-none bg-surface p-6 font-mono text-[14px] leading-6 outline-none focus-visible:outline-none"
        />
      ) : (
        <div className="builder-scroll relative min-h-0 flex-1" onClick={() => field.current?.focus()}>
          {mathlive.data ? (
            <div className="flex min-h-full items-center px-6 py-4">
              <MathInput
                key={draft.revision}
                ref={field}
                mathlive={mathlive.data}
                initialLatex={draft.latex}
                label={t('builders.equation.fieldLabel')}
                autoFocus
                className="builder-formula min-w-0 flex-1"
                onReady={draft.setUnsupported}
                onUserInput={draft.setLatex}
              />
            </div>
          ) : (
            <p role="status" className="flex h-full items-center justify-center gap-2 text-[13px] text-muted-foreground">
              <Spinner aria-hidden /> {t('builders.equation.loadingEditor')}
            </p>
          )}
          {mathlive.data && draft.latex === '' && <p className="pointer-events-none absolute inset-x-4 bottom-4 text-center text-[13px] text-muted-foreground">{t('builders.equation.fieldHint')}</p>}
        </div>
      )}
      <SymbolPicker
        disabled={showCode || !mathlive.data}
        onInsert={(snippet) => field.current?.insert(snippet)}
        trailing={
          <Toggle size="sm" pressed={showCode} disabled={mathlive.isError} onPressedChange={setCodeChosen} aria-label={t('builders.equation.latexField')}>
            <CodeIcon /> <span className="max-sm:hidden">LaTeX</span>
          </Toggle>
        }
      />
    </>
  );
}
