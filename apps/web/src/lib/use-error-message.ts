import { isApiError } from '@latexws/api-client';
import { useTranslation } from 'react-i18next';

/** Human message for any error, without leaking internals. */
export function useErrorMessage() {
  const { t } = useTranslation();
  return (error: unknown): string => {
    if (isApiError(error)) {
      if (error.status === 0) return t('errors.network');
      if (error.status === 401) return t('errors.unauthorized');
      if (error.status === 404) return t('errors.notFound');
      return error.detail || t('errors.generic');
    }
    return t('common.unknownError');
  };
}
