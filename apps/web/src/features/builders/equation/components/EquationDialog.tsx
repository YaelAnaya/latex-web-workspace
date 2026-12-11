import { useQuery } from '@tanstack/react-query';
import { CheckIcon, CopyIcon, TriangleAlertIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { DiscardChangesDialog } from '../../components/DiscardChangesDialog';
import { PackageWarning } from '../../components/PackageWarning';
import { StaleAlert } from '../../components/StaleAlert';
import { isValidLabel } from '../../lib/label';
import { missingPackages } from '../../lib/preamble';
import type { BuildersController, BuilderRequest } from '../../use-builders';
import {
  EQUATION_MODE,
  findMathLiveOnlyCommands,
  hasPlaceholder,
  isBlockMode,
  requiredPackages,
  wrapEquation,
  type EquationMode,
} from '../lib/latex';
import { loadMathLive } from '../lib/load-mathlive';
import { MathInput, type MathInputHandle } from './MathInput';
import { SymbolPalette } from './SymbolPalette';

interface EquationDialogProps {
  request: BuilderRequest;
  controller: BuildersController;
}

const MODES: readonly EquationMode[] = [EQUATION_MODE.INLINE, EQUATION_MODE.DISPLAY, EQUATION_MODE.EQUATION];

export function EquationDialog({ request, controller }: EquationDialogProps) {
  const { t } = useTranslation();
  const { context } = request;
  // Frozen at open: the draft is initialised once; revalidation only refreshes the target range.
  const [initial] = useState(() => context.existing ?? { latex: '', mode: EQUATION_MODE.INLINE, label: '' });
  const [latex, setLatex] = useState(initial.latex);
  const [mode, setMode] = useState<EquationMode>(initial.mode);
  const [label, setLabel] = useState(initial.label);
  const [unsupported, setUnsupported] = useState<string[]>([]);
  const [stale, setStale] = useState(false);
  const [revalidateFailed, setRevalidateFailed] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const inputRef = useRef<MathInputHandle>(null);
  const previewRef = useRef<MathInputHandle>(null);

  const mathlive = useQuery({ queryKey: ['mathlive'], queryFn: loadMathLive, staleTime: Infinity, gcTime: Infinity, retry: false });
  const editing = context.existing !== null;

  const output = wrapEquation({ latex, mode, label });
  const needed = requiredPackages(latex);
  const missing = missingPackages(needed, context.preamble);
  const placeholder = hasPlaceholder(latex);
  const nonStandard = findMathLiveOnlyCommands(latex).filter((name) => name !== 'placeholder');
  const labelInvalid = mode === EQUATION_MODE.EQUATION && label.trim() !== '' && !isValidLabel(label.trim());
  const changed = latex !== initial.latex || mode !== initial.mode || label !== initial.label;
  const canInsert = latex.trim() !== '' && !placeholder && !labelInvalid && (!editing || changed);

  // Keep the rendered preview in sync with the generated formula (external widget → effect).
  const previewLatex = mode === EQUATION_MODE.INLINE ? latex : `\\displaystyle ${latex}`;
  useEffect(() => {
    previewRef.current?.setLatex(previewLatex);
  }, [previewLatex, mathlive.data]);

  const requestClose = () => (changed ? setConfirmDiscard(true) : controller.cancel());

  const onTextareaChange = (value: string) => {
    setLatex(value);
    inputRef.current?.setLatex(value);
    setUnsupported(inputRef.current?.unsupportedCommands() ?? []);
  };

  const confirm = () => {
    const outcome = controller.insert(output, { block: isBlockMode(mode) });
    if (!outcome.ok) {
      setStale(true);
      setRevalidateFailed(false);
    }
  };

  const revalidate = () => {
    if (controller.revalidate()) {
      setStale(false);
      setRevalidateFailed(false);
    } else setRevalidateFailed(true);
  };

  const copy = () => {
    navigator.clipboard.writeText(output).then(
      () => setCopied(output),
      () => setCopied(null),
    );
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] gap-3 overflow-y-auto sm:max-w-[720px]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            controller.restoreFocus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{editing ? t('builders.equation.titleEdit') : t('builders.equation.title')}</DialogTitle>
            <DialogDescription>{t('builders.fileContext', { name: context.fileName })}</DialogDescription>
          </DialogHeader>

          {editing && (
            <div className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-[13px]">
              <div className="text-muted-foreground">{t('builders.equation.original')}</div>
              <code className="block max-h-16 overflow-auto font-mono text-[12px] whitespace-pre-wrap">{context.guard.expectedText}</code>
            </div>
          )}

          {mathlive.isPending && (
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
              <Spinner aria-label={t('common.loading')} /> {t('builders.equation.loadingEditor')}
            </p>
          )}
          {mathlive.isError && (
            <Alert variant="destructive">
              <TriangleAlertIcon aria-hidden />
              <AlertTitle>{t('builders.equation.editorFailed')}</AlertTitle>
              <AlertDescription>
                {t('builders.equation.editorFailedHint')}{' '}
                <Button type="button" variant="outline" size="xs" onClick={() => void mathlive.refetch()}>
                  {t('common.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {mathlive.data && (
            <>
              <SymbolPalette onInsert={(snippet) => inputRef.current?.insert(snippet)} />
              <div className="rounded-lg border border-input p-2 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                <MathInput
                  ref={inputRef}
                  mathlive={mathlive.data}
                  initialLatex={initial.latex}
                  label={t('builders.equation.fieldLabel')}
                  autoFocus
                  onReady={setUnsupported}
                  onUserInput={(value, problems) => {
                    setLatex(value);
                    setUnsupported(problems);
                  }}
                />
              </div>
            </>
          )}

          <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <legend className="mb-1 text-[13px] font-medium">{t('builders.equation.mode.label')}</legend>
            {MODES.map((value) => (
              <label key={value} className="flex items-center gap-1.5 text-[13px]">
                <input
                  type="radio"
                  name="equation-mode"
                  value={value}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                  className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                />
                {t(`builders.equation.mode.${value}`)}
              </label>
            ))}
          </fieldset>

          {mode === EQUATION_MODE.EQUATION && (
            <div className="flex flex-col gap-1">
              <label htmlFor="equation-label" className="text-[13px] font-medium">
                {t('builders.equation.labelField')}
              </label>
              <Input
                id="equation-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="eq:energia"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={labelInvalid}
                aria-describedby={labelInvalid ? 'equation-label-error' : undefined}
                className="font-mono"
              />
              {labelInvalid && (
                <p id="equation-label-error" className="text-[12px] text-destructive">
                  {t('builders.labelInvalid')}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1">
            <div className="text-[13px] font-medium">{t('builders.equation.preview')}</div>
            <div
              className="min-h-12 overflow-x-auto rounded-md border border-border bg-muted/30 px-2 py-1"
              role="group"
              aria-label={t('builders.equation.preview')}
            >
              {mathlive.data ? (
                <MathInput ref={previewRef} mathlive={mathlive.data} initialLatex={previewLatex} label={t('builders.equation.preview')} readOnly />
              ) : (
                <code className="font-mono text-[12px]">{latex}</code>
              )}
              {mode === EQUATION_MODE.EQUATION && <div className="text-right text-[12px] text-muted-foreground">({t('builders.equation.numberHint')})</div>}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="equation-latex" className="text-[13px] font-medium">
              {t('builders.equation.latexField')}
            </label>
            <textarea
              id="equation-latex"
              value={latex}
              onChange={(event) => onTextareaChange(event.target.value)}
              rows={3}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-describedby="equation-latex-hint"
              className="min-h-16 w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-[13px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
            <p id="equation-latex-hint" className="text-[12px] text-muted-foreground">
              {t('builders.equation.latexHint')}
            </p>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <div className="text-[13px] font-medium">{t('builders.equation.output')}</div>
              <Button type="button" variant="ghost" size="xs" onClick={copy}>
                {copied === output ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
                {copied === output ? t('builders.copied') : t('builders.copy')}
              </Button>
            </div>
            <pre
              tabIndex={0}
              aria-label={t('builders.equation.output')}
              className="max-h-28 overflow-auto rounded-md border border-border bg-muted/30 px-2 py-1.5 font-mono text-[12px] whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {output}
            </pre>
          </div>

          <div className="flex flex-col gap-2" aria-live="polite">
            {unsupported.length > 0 && (
              <Alert variant="destructive">
                <TriangleAlertIcon aria-hidden />
                <AlertTitle>{t('builders.equation.unsupportedTitle')}</AlertTitle>
                <AlertDescription>
                  <code className="font-mono">{unsupported.join(', ')}</code>. {t('builders.equation.unsupportedHint')}
                </AlertDescription>
              </Alert>
            )}
            {placeholder && (
              <Alert variant="destructive">
                <TriangleAlertIcon aria-hidden />
                <AlertTitle>{t('builders.equation.placeholderTitle')}</AlertTitle>
                <AlertDescription>{t('builders.equation.placeholderHint')}</AlertDescription>
              </Alert>
            )}
            {nonStandard.length > 0 && (
              <Alert role="status">
                <TriangleAlertIcon aria-hidden />
                <AlertTitle>{t('builders.equation.nonStandardTitle')}</AlertTitle>
                <AlertDescription>
                  <code className="font-mono">{nonStandard.map((name) => `\\${name}`).join(', ')}</code>. {t('builders.equation.nonStandardHint')}
                </AlertDescription>
              </Alert>
            )}
            <PackageWarning missing={missing} preamble={context.preamble} needed={needed.map((item) => item.package)} />
            {stale && <StaleAlert noTarget={revalidateFailed} onRevalidate={revalidate} />}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.cancel')}
            </Button>
            <Button type="button" disabled={!canInsert} onClick={confirm}>
              {editing ? t('builders.replace') : t('builders.insert')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DiscardChangesDialog open={confirmDiscard} onOpenChange={setConfirmDiscard} onDiscard={controller.cancel} />
    </>
  );
}
