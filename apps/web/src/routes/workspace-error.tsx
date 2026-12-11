import { Link, type ErrorComponentProps } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/app/QueryState';
import { Button } from '@/components/ui/button';

export function WorkspaceError({ error, reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <main id="main" tabIndex={-1} className="grid h-full place-items-center p-6">
      <div className="flex max-w-md flex-col items-center gap-3">
        <ErrorState title={t('workspace.loadError')} error={error} onRetry={reset} />
        <Button asChild variant="ghost">
          <Link to="/projects">{t('errors.goToProjects')}</Link>
        </Button>
      </div>
    </main>
  );
}
