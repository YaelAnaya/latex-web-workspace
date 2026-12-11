import { Link } from '@tanstack/react-router';
import { ArrowLeftIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

export type BackTarget = { to: '/projects' } | { to: '/projects/$projectId'; projectId: string };

/** Header for secondary pages (settings). */
export function PageHeader({ title, back }: { title: string; back: BackTarget }) {
  const { t } = useTranslation();
  const content = (
    <>
      <ArrowLeftIcon data-icon="inline-start" />
      {t('common.back')}
    </>
  );
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-2">
      <Button variant="ghost" size="sm" asChild>
        {back.to === '/projects' ? (
          <Link to="/projects">{content}</Link>
        ) : (
          <Link to="/projects/$projectId" params={{ projectId: back.projectId }}>
            {content}
          </Link>
        )}
      </Button>
      <h1 className="text-[14px] font-medium">{title}</h1>
    </header>
  );
}
