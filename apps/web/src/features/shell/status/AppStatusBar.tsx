import { useTranslation } from 'react-i18next';
import { NotificationsSegment, ProblemsSegment, ServerSegment, VersionLabel } from './StatusSegments';

/**
 * Status bar of the root views (under the content; the sidebar keeps the full height): local server
 * and problems on the left, notifications and version on the right. Each segment opens the activity
 * stack on its filter. The editor's own status bar carries the same app segments.
 */
export function AppStatusBar() {
  const { t } = useTranslation();
  return (
    <footer aria-label={t('status.label')} className="flex h-7 shrink-0 items-stretch overflow-hidden border-t border-border bg-surface text-[12px] text-muted-foreground">
      <ServerSegment className="pl-3" />
      <ProblemsSegment />
      <span className="min-w-0 flex-1" />
      <NotificationsSegment />
      <VersionLabel className="pr-3" />
    </footer>
  );
}
