import { isApiError } from '@latexws/api-client';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/lib/use-error-message';

const KEYS = {
  GAP_UNTESTED: 'research.errors.untested',
  GAP_EVIDENCE_PENDING: 'research.errors.evidencePending',
  FINDING_NOT_FOUND: 'research.errors.notFound',
} as const;

export function useFindingError() {
  const { t } = useTranslation();
  const generic = useErrorMessage();
  return (error: unknown): string => {
    const key = isApiError(error) ? KEYS[error.code as keyof typeof KEYS] : undefined;
    return key ? t(key) : generic(error);
  };
}
