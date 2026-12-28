import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BuilderFrame } from '../../components/BuilderFrame';
import type { BuildersController, BuilderRequest } from '../../use-builders';
import { useInsertion } from '../../use-insertion';
import { useTableDraft } from '../use-table-draft';
import { SizeStep } from './SizeStep';
import { StyleStep } from './StyleStep';
import { TableGrid } from './TableGrid';

interface TableDialogProps {
  request: BuilderRequest;
  controller: BuildersController;
}

const STEP = { SIZE: 0, CONTENT: 1, STYLE: 2 } as const;

/** Table builder: how big (or paste it), what it says, how it looks. */
export function TableDialog({ request, controller }: TableDialogProps) {
  const { t } = useTranslation();
  const { context } = request;
  const [step, setStep] = useState<number>(STEP.SIZE);
  const draft = useTableDraft(context);
  const insertion = useInsertion(controller);
  const valid = draft.errors.length === 0;

  const submit = () => {
    if (valid) insertion.insert(draft.code, true);
    else setStep(STEP.STYLE);
  };

  return (
    <BuilderFrame
      title={t('builders.table.title')}
      fileName={context.fileName}
      controller={controller}
      steps={[t('builders.table.steps.size'), t('builders.table.steps.content'), t('builders.table.steps.style')]}
      step={step}
      onStepChange={setStep}
      status={insertion.status ?? draft.notice ?? (step === STEP.STYLE ? draft.status : null)}
      dirty={draft.dirty}
      canSubmit={valid}
      submitLabel={t('builders.insert')}
      onSubmit={submit}
      onShortcut={submit}
    >
      {step === STEP.SIZE && <SizeStep draft={draft} onDone={() => setStep(STEP.CONTENT)} />}
      {step === STEP.CONTENT && <TableGrid draft={draft} />}
      {step === STEP.STYLE && <StyleStep draft={draft} />}
    </BuilderFrame>
  );
}
