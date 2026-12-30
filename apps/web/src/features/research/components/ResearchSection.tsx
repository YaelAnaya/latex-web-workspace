import { Link } from '@tanstack/react-router';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import { ResearchSessionSummary } from '@/features/library/components/ResearchSessionSummary';
import { useResearchSessions } from '../findings-api';

/** The searches of the project in the editor's panel (R2-02): collapsed and read only once opened. */
export function ResearchSection({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className="border-t border-border">
      <div className="flex h-7 items-center pr-3">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1 text-left text-[12px] font-semibold tracking-wide text-muted-foreground uppercase outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <Chevron aria-hidden className="size-4 shrink-0" />
          <span className="truncate">{t('research.title')}</span>
        </button>
        <Link to="/projects/$projectId/research" params={{ projectId }} className="text-[12px] text-primary hover:underline focus-visible:underline">
          {t('research.open')}
        </Link>
      </div>
      <div id={bodyId} hidden={!open}>
        {open && <SessionList projectId={projectId} />}
      </div>
    </section>
  );
}

export function SessionList({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const sessions = useResearchSessions(projectId);
  if (sessions.isError && !sessions.data) return <ErrorState title={t('research.loadFailed')} error={sessions.error} onRetry={() => void sessions.refetch()} className="m-2" />;
  if (!sessions.data) return <LoadingState className="p-3" />;
  if (sessions.data.length === 0) return <p className="px-3 py-2 text-[12px] text-pretty text-muted-foreground">{t('research.empty.searches')}</p>;
  return (
    <ul className="px-3 pb-3">
      {sessions.data.map((s) => (
        <li key={s.id}>
          <ResearchSessionSummary projectId={projectId} sessionId={s.id} />
        </li>
      ))}
    </ul>
  );
}
