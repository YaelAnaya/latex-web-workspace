import { BellIcon } from 'lucide-react';
import type { ComponentPropsWithoutRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useUnreadCount } from '@/components/app/toast/notification-store';
import { cn } from '@/lib/utils';
import { ACTIVITY_FILTERS, useActivityStore, type ActivityFilter } from '@/stores/activity-store';
import { ServerDot } from './ServerDot';
import { countProblems, useAppProblems } from './use-app-problems';
import { SERVER_STATES, useServerStatus } from './use-server-status';

const SEGMENT =
  'flex h-full shrink-0 items-center gap-1.5 px-2.5 whitespace-nowrap tabular-nums outline-none hover:bg-foreground/[0.05] hover:text-foreground aria-expanded:bg-foreground/[0.06] aria-expanded:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring';

/** A status-bar button that opens the activity stack on `filter` (the same one again closes it). */
function ActivitySegment({ filter, className, ...props }: { filter: ActivityFilter } & ComponentPropsWithoutRef<'button'>) {
  const expanded = useActivityStore((s) => s.open && s.filter === filter);
  const toggle = useActivityStore((s) => s.toggle);
  return <button type="button" aria-expanded={expanded} onClick={() => toggle(filter)} className={cn(SEGMENT, className)} {...props} />;
}

export function ServerSegment({ className }: { className?: string }) {
  const { t } = useTranslation();
  const server = useServerStatus();
  return (
    <ActivitySegment filter={ACTIVITY_FILTERS.SERVER} className={className}>
      <ServerDot state={server.state} />
      {/* Every label stacked in one cell: the segment keeps the widest width, so nothing after it moves
          when "Checking…" turns into "Local server". */}
      <span className="grid">
        {Object.values(SERVER_STATES).map((state) => (
          <span key={state} aria-hidden={state !== server.state} className={cn('col-start-1 row-start-1', state !== server.state && 'invisible')}>
            {t(`status.server.${state}`)}
          </span>
        ))}
      </span>
    </ActivitySegment>
  );
}

/** "2 errores · 3 advertencias" across every project's latest build. */
export function ProblemsSegment() {
  const { t } = useTranslation();
  const counts = countProblems(useAppProblems());
  return (
    <ActivitySegment filter={ACTIVITY_FILTERS.PROBLEMS}>
      <span className={cn(counts.error > 0 && 'text-error')}>{t('status.errors', { count: counts.error })}</span>
      <span aria-hidden>·</span>
      <span className={cn(counts.warning > 0 && 'text-warning')}>{t('status.warnings', { count: counts.warning })}</span>
    </ActivitySegment>
  );
}

export function NotificationsSegment() {
  const { t } = useTranslation();
  const unread = useUnreadCount();
  return (
    <ActivitySegment filter={ACTIVITY_FILTERS.NOTIFICATIONS}>
      <BellIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
      {unread ? t('status.unread', { count: unread }) : t('status.notifications')}
    </ActivitySegment>
  );
}

export function VersionLabel({ className }: { className?: string }) {
  const { t } = useTranslation();
  const version = useServerStatus().version;
  // Reserve the slot before /health answers, so the notifications segment doesn't jump left.
  if (!version) return <span aria-hidden className={cn('invisible px-2.5 leading-7 tabular-nums', className)}>{t('status.version', { version: '0.0.0' })}</span>;
  const label = t('status.version', { version });
  // Pre-release builds carry long versions ("0.2.0-rc.12+20261216.a1b2c3d"): the version gives way first.
  return (
    <span title={label} className={cn('min-w-0 truncate px-2.5 leading-7 whitespace-nowrap tabular-nums', className)}>
      {label}
    </span>
  );
}
