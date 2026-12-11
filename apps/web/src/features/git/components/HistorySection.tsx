import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { useGitLog } from '../api';
import { SectionShell } from './SectionShell';

/** Recent commits, collapsed by default (the log is only requested once opened). */
export function HistorySection({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  return (
    <SectionShell title={t('workspace.git.history.title')} defaultOpen={false}>
      <HistoryList projectId={projectId} />
    </SectionShell>
  );
}

function HistoryList({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const log = useGitLog(projectId, true);
  if (log.isError) return <ErrorState title={t('workspace.git.history.loadError')} error={log.error} onRetry={() => void log.refetch()} className="m-2" />;
  if (!log.data) return <LoadingState className="p-3" />;
  if (log.data.items.length === 0) return <p className="px-3 py-2 text-[12px] text-muted-foreground">{t('workspace.git.history.empty')}</p>;
  return (
    <ol aria-label={t('workspace.git.history.title')}>
      {log.data.items.map((commit) => (
        <li key={commit.hash} className="px-3 py-1.5" title={commit.authorEmail}>
          <p className="truncate text-[13px]" title={commit.subject}>
            {commit.subject}
          </p>
          <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <code className="font-mono">{commit.shortHash}</code>
            <span aria-hidden>·</span>
            <span className="truncate">{t('workspace.git.history.by', { author: commit.authorName })}</span>
            <span aria-hidden>·</span>
            <time dateTime={commit.authoredAt} title={formatDateTime(commit.authoredAt, i18n.language)} className="shrink-0">
              {formatRelativeTime(commit.authoredAt, i18n.language)}
            </time>
          </p>
        </li>
      ))}
    </ol>
  );
}
