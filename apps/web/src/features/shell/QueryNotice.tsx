import { isApiError } from '@latexws/api-client';
import { useTranslation } from 'react-i18next';
import { StaleChip, StaleToast } from '@/components/app/states/StaleNotice';
import { formatRelativeTime } from '@/lib/format';
import { useErrorMessage } from '@/lib/use-error-message';
import type { QueryNoticeState } from './use-query-notice';

/** Header chip of a failing list ("Offline · data from 2 min ago"); reopens the toast. */
export function QueryNoticeChip({ notice }: { notice: QueryNoticeState }) {
  const { t, i18n } = useTranslation();
  if (!notice.failing) return null;
  const label = notice.hasData ? t('states.staleChip', { when: formatRelativeTime(new Date(notice.query.dataUpdatedAt).toISOString(), i18n.language) }) : t('states.staleChipNoData');
  return <StaleChip label={label} onClick={notice.reopen} />;
}

/** Toast of a failing list: keeps the last data on screen, offers Retry and the technical detail. */
export function QueryNoticeToast({ notice, className }: { notice: QueryNoticeState; className?: string }) {
  const { t } = useTranslation();
  const message = useErrorMessage()(notice.query.error);
  if (!notice.open) return null;
  const requestId = isApiError(notice.query.error) ? notice.query.error.requestId : null;
  return (
    <StaleToast
      title={notice.hasData ? t('states.staleTitle') : t('states.loadFailedTitle')}
      description={notice.hasData ? t('states.staleDescription') : t('states.loadFailedDescription')}
      onRetry={() => void notice.query.refetch()}
      retrying={notice.query.isFetching}
      details={[message, requestId && t('common.requestId', { id: requestId })].filter(Boolean).join('\n')}
      onClose={notice.dismiss}
      className={className}
    />
  );
}
