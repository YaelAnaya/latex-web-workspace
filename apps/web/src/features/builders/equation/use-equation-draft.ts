import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BuilderContext } from '../lib/builder-session';
import { isValidLabel } from '../lib/label';
import { packageStatus, type BuilderStatus } from '../lib/status';
import { EQUATION_MODE, findMathLiveOnlyCommands, hasPlaceholder, isBlockMode, requiredPackages, wrapEquation, type EquationMode } from './lib/latex';

/** Cursor inside a sentence → inline; on a line of its own → displayed. */
function initialMode({ guard }: BuilderContext): EquationMode {
  const before = guard.expectedBefore.split('\n').at(-1) ?? '';
  const after = guard.expectedAfter.split('\n')[0] ?? '';
  return (before + after).trim() ? EQUATION_MODE.INLINE : EQUATION_MODE.DISPLAY;
}

export function useEquationDraft(context: BuilderContext) {
  const { t } = useTranslation();
  // Frozen at open: revalidation only refreshes the target range.
  const [initial] = useState(() => context.existing ?? { latex: '', mode: initialMode(context), label: '' });
  const [latex, setLatexState] = useState(initial.latex);
  const [mode, setMode] = useState<EquationMode>(initial.mode);
  const [label, setLabel] = useState(initial.label);
  const [unsupported, setUnsupported] = useState<string[]>([]);
  const [replaced, setReplaced] = useState<string | null>(null);
  /** Changes when the formula is replaced from outside the field, which then has to be rebuilt. */
  const [revision, setRevision] = useState(0);

  const setLatex = (next: string, problems: string[] = []) => {
    setLatexState(next);
    setUnsupported(problems);
    setReplaced(null);
  };
  const replace = (next: string) => {
    setLatex(next);
    setRevision((current) => current + 1);
  };
  const startFrom = (template: string) => {
    replace(template);
    // Untouched templates are not worth recovering.
    if (latex.trim() !== '' && !hasPlaceholder(latex)) setReplaced(latex);
  };

  const incomplete = latex.trim() === '' || hasPlaceholder(latex);
  const labelInvalid = mode === EQUATION_MODE.EQUATION && label.trim() !== '' && !isValidLabel(label.trim());
  const dirty = latex !== initial.latex || mode !== initial.mode || label !== initial.label;
  const nonStandard = findMathLiveOnlyCommands(latex).filter((name) => name !== 'placeholder');

  const status = ((): BuilderStatus | null => {
    if (replaced !== null) return { tone: 'info', text: t('builders.equation.replaced'), action: { label: t('builders.undo'), run: () => replace(replaced) } };
    if (labelInvalid) return { tone: 'error', text: t('builders.labelInvalid') };
    if (unsupported.length > 0) return { tone: 'warning', text: t('builders.equation.unsupportedTitle', { commands: unsupported.join(', ') }), detail: t('builders.equation.unsupportedHint') };
    if (hasPlaceholder(latex)) return { tone: 'info', text: t('builders.equation.placeholderTitle') };
    if (nonStandard.length > 0) return { tone: 'warning', text: t('builders.equation.nonStandardTitle', { commands: nonStandard.map((name) => `\\${name}`).join(', ') }), detail: t('builders.equation.nonStandardHint') };
    return packageStatus(t, requiredPackages(latex), context.preamble);
  })();

  return {
    latex,
    revision,
    setLatex,
    setUnsupported,
    startFrom,
    mode,
    setMode,
    label,
    setLabel,
    labelInvalid,
    incomplete,
    dirty,
    status,
    canInsert: !incomplete && !labelInvalid && (context.existing === null || dirty),
    output: wrapEquation({ latex, mode, label }),
    block: isBlockMode(mode),
  };
}

export type EquationDraftState = ReturnType<typeof useEquationDraft>;
