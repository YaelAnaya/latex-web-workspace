import { TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

interface StaleAlertProps {
  /** Revalidation was tried and there is no .tex document to target. */
  noTarget: boolean;
  onRevalidate: () => void;
}

/** The document changed since the dialog opened: nothing was inserted; ask to revalidate. */
export function StaleAlert({ noTarget, onRevalidate }: StaleAlertProps) {
  const { t } = useTranslation();
  return (
    <Alert variant="destructive">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>{t('builders.staleTitle')}</AlertTitle>
      <AlertDescription>
        <p>{noTarget ? t('builders.staleNoTarget') : t('builders.staleHint')}</p>
        <Button type="button" variant="outline" size="xs" className="mt-1" onClick={onRevalidate}>
          {t('builders.revalidate')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
