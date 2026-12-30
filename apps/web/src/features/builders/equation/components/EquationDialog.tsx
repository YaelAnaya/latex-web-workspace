import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BuilderFrame } from '../../components/BuilderFrame';
import type { BuildersController, BuilderRequest } from '../../use-builders';
import { useInsertion } from '../../use-insertion';
import { useMathLive } from '../lib/use-mathlive';
import { useEquationDraft } from '../use-equation-draft';
import { FormulaStep } from './FormulaStep';
import { PlacementStep } from './PlacementStep';
import { TemplateStep } from './TemplateStep';

interface EquationDialogProps {
  request: BuilderRequest;
  controller: BuildersController;
}

const STEP = { TEMPLATE: 0, FORMULA: 1, PLACEMENT: 2 } as const;

/** Equation builder: start from a shape, fill it in, choose where it goes. Editing starts at the formula. */
export function EquationDialog({ request, controller }: EquationDialogProps) {
  const { t } = useTranslation();
  const { context } = request;
  const editing = context.existing !== null;
  const [step, setStep] = useState<number>(editing ? STEP.FORMULA : STEP.TEMPLATE);
  const draft = useEquationDraft(context);
  const insertion = useInsertion(controller);
  const mathlive = useMathLive();

  const loadFailure = mathlive.isError
    ? ({
        tone: 'error',
        text: t('builders.equation.editorFailed'),
        detail: t('builders.equation.editorFailedHint'),
        action: { label: t('common.retry'), run: () => void mathlive.refetch() },
      } as const)
    : null;

  const submit = () => {
    if (draft.canInsert) insertion.insert(draft.output, draft.block);
    else setStep(draft.incomplete ? STEP.FORMULA : STEP.PLACEMENT);
  };

  return (
    <BuilderFrame
      title={editing ? t('builders.equation.titleEdit') : t('builders.equation.title')}
      fileName={context.fileName}
      controller={controller}
      steps={[t('builders.equation.steps.template'), t('builders.equation.steps.formula'), t('builders.equation.steps.placement')]}
      step={step}
      onStepChange={setStep}
      status={insertion.status ?? loadFailure ?? (step === STEP.TEMPLATE ? null : draft.status)}
      dirty={draft.dirty}
      canSubmit={draft.canInsert}
      submitLabel={editing ? t('builders.replace') : t('builders.insert')}
      onSubmit={submit}
      onShortcut={submit}
    >
      {step === STEP.TEMPLATE && (
        <TemplateStep
          onPick={(latex) => {
            draft.startFrom(latex);
            setStep(STEP.FORMULA);
          }}
        />
      )}
      {step === STEP.FORMULA && <FormulaStep draft={draft} />}
      {step === STEP.PLACEMENT && <PlacementStep draft={draft} />}
    </BuilderFrame>
  );
}
