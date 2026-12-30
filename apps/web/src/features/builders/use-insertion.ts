import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BuilderStatus } from './lib/status';
import type { BuildersController } from './use-builders';

/** Inserts through the version guard; when the document changed, `status` explains it and offers to revalidate. */
export function useInsertion(controller: BuildersController) {
  const { t } = useTranslation();
  const [problem, setProblem] = useState<'stale' | 'no-target' | null>(null);

  const status: BuilderStatus | null = problem && {
    tone: 'error',
    text: t('builders.staleTitle'),
    detail: problem === 'stale' ? t('builders.staleHint') : t('builders.staleNoTarget'),
    action: { label: t('builders.revalidate'), run: () => setProblem(controller.revalidate() ? null : 'no-target') },
  };

  return {
    status,
    insert: (text: string, block: boolean) => {
      if (!controller.insert(text, { block }).ok) setProblem('stale');
    },
  };
}
