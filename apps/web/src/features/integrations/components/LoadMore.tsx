import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

export interface LoadMoreProps {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  /** The last "load more" request failed (the rows already loaded stay visible). */
  isError: boolean;
  onLoadMore: () => void;
}

/** "Cargar más" footer of a cursor-paginated list; renders nothing once the last page is loaded. */
export function LoadMore({ hasNextPage, isFetchingNextPage, isError, onLoadMore }: LoadMoreProps) {
  const { t } = useTranslation();
  if (!hasNextPage) return null;
  return (
    <div className="flex flex-col items-center gap-1 border-t border-border px-3 py-2">
      {isError && !isFetchingNextPage && (
        <p role="alert" className="text-[12px] text-destructive">
          {t('integrations.pagination.loadMoreError')}
        </p>
      )}
      <Button type="button" variant="outline" size="sm" disabled={isFetchingNextPage} onClick={onLoadMore}>
        {isFetchingNextPage && <Spinner data-icon="inline-start" />}
        {t(isFetchingNextPage ? 'integrations.pagination.loadingMore' : isError ? 'common.retry' : 'integrations.pagination.loadMore')}
      </Button>
    </div>
  );
}
