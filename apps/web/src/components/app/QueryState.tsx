import { isApiError } from '@latexws/api-client';
import { AlertCircleIcon, RotateCwIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/lib/use-error-message';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

export function ErrorState({ title, error, onRetry, className }: { title: string; error: unknown; onRetry?: () => void; className?: string }) {
  const { t } = useTranslation();
  const message = useErrorMessage()(error);
  const requestId = isApiError(error) ? error.requestId : null;
  return (
    <Empty role="alert" className={cn('border border-border', className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon" className="text-error">
          <AlertCircleIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
        {requestId && <p className="font-mono text-[11px] text-muted-foreground">{t('common.requestId', { id: requestId })}</p>}
      </EmptyHeader>
      {onRetry && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RotateCwIcon data-icon="inline-start" />
            {t('common.retry')}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

export function LoadingState({ label, className }: { label?: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <div role="status" className={cn('flex items-center justify-center gap-2 p-6 text-muted-foreground', className)}>
      <Spinner />
      <span>{label ?? t('common.loading')}</span>
    </div>
  );
}
