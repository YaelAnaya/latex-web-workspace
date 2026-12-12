import { ChevronDownIcon, ChevronRightIcon, RefreshCwIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import type { ActivityEvent } from '@/lib/api-contract';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useActivity } from '../api';
import { useFormatClient } from '../use-format-client';
import { LoadMore } from './LoadMore';

const OUTCOMES = new Set(['success', 'denied', 'failure', 'unavailable']);

/** Recent audit events (action, outcome, actor, time). Collapsed by default: fetched only once opened. */
export function ActivitySection({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className="border-t border-border">
      <div className="flex h-7 items-center pr-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1 text-left text-[12px] font-semibold tracking-wide text-muted-foreground uppercase outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <Chevron aria-hidden className="size-4 shrink-0" />
          <span className="truncate">{t('integrations.activity.title')}</span>
        </button>
      </div>
      <div id={bodyId} hidden={!open}>
        {open && <ActivityList projectId={projectId} />}
      </div>
    </section>
  );
}

function ActivityList({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const activity = useActivity(projectId);
  if (activity.isError && !activity.data) {
    return <ErrorState title={t('integrations.activity.loadError')} error={activity.error} onRetry={() => void activity.refetch()} className="m-2" />;
  }
  if (!activity.data) return <LoadingState className="p-3" />;
  return (
    <div>
      <div className="flex justify-end px-2">
        <IconButton label={t('integrations.activity.refresh')} size="icon-xs" disabled={activity.isFetching} onClick={() => void activity.refetch()}>
          <RefreshCwIcon className={activity.isFetching ? 'animate-spin motion-reduce:animate-none' : undefined} />
        </IconButton>
      </div>
      {activity.data.length === 0 ? (
        <p className="px-3 py-2 text-[12px] text-muted-foreground">{t('integrations.activity.empty')}</p>
      ) : (
        <ol aria-label={t('integrations.activity.title')}>
          {activity.data.map((event) => (
            <ActivityRow key={event.id} event={event} language={i18n.language} />
          ))}
        </ol>
      )}
      <LoadMore
        hasNextPage={activity.hasNextPage}
        isFetchingNextPage={activity.isFetchingNextPage}
        isError={activity.isFetchNextPageError}
        onLoadMore={() => void activity.fetchNextPage()}
      />
    </div>
  );
}

function ActivityRow({ event, language }: { event: ActivityEvent; language: string }) {
  const { t } = useTranslation();
  const formatClient = useFormatClient();
  const actor = formatClient(event.clientKind, event.clientLabel) ?? t('integrations.activity.system');
  const outcome = OUTCOMES.has(event.outcome) ? t(`integrations.activity.outcome.${event.outcome as 'success'}`) : event.outcome;
  return (
    <li className="px-3 py-1.5">
      <p className="flex items-baseline gap-1.5 text-[13px]">
        <code className="min-w-0 truncate font-mono text-[12px]" title={event.action}>
          {event.action}
        </code>
        <span className={cn('shrink-0 text-[11px]', event.outcome === 'success' ? 'text-success' : 'text-warning')}>{outcome}</span>
      </p>
      <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <span className="truncate">{t('integrations.activity.by', { actor })}</span>
        <span aria-hidden>·</span>
        <time dateTime={event.createdAt} title={formatDateTime(event.createdAt, language)} className="shrink-0">
          {formatRelativeTime(event.createdAt, language)}
        </time>
      </p>
    </li>
  );
}
