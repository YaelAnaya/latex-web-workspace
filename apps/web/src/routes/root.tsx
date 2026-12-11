import { Link, Outlet, type ErrorComponentProps } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/app/QueryState';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { TooltipProvider } from '@/components/ui/tooltip';

export function RootLayout() {
  const { t } = useTranslation();
  return (
    <TooltipProvider delayDuration={400}>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('app.skipToContent')}
      </a>
      <Outlet />
    </TooltipProvider>
  );
}

export function NotFound() {
  const { t } = useTranslation();
  return (
    <main id="main" tabIndex={-1} className="grid h-full place-items-center p-6">
      <Empty>
        <EmptyHeader>
          <EmptyTitle className="text-xl">{t('errors.notFoundTitle')}</EmptyTitle>
          <EmptyDescription>{t('errors.notFound')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild variant="outline">
            <Link to="/projects">{t('errors.goToProjects')}</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </main>
  );
}

export function RootErrorBoundary({ error, reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <main id="main" tabIndex={-1} className="grid h-full place-items-center p-6">
      <ErrorState title={t('errors.generic')} error={error} onRetry={reset} className="max-w-md" />
    </main>
  );
}
