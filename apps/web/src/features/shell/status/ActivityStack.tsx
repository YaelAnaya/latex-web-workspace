import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRightIcon, CircleAlertIcon, CircleCheckIcon, InfoIcon, RefreshCwIcon, TriangleAlertIcon, XIcon, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotificationStore, useUnreadCount } from '@/components/app/toast/notification-store';
import { useToastStore, type ToastTone } from '@/components/app/toast/toast-store';
import { explain } from '@/features/build/lib/explain';
import { MiddleTruncate } from '@/components/app/MiddleTruncate';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ACTIVITY_FILTERS, useActivityStore, type ActivityFilter } from '@/stores/activity-store';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { countProblems, useAppProblems, type AppProblem } from './use-app-problems';
import { SERVER_STATES, serverHost, useServerLatency, useServerStatus } from './use-server-status';
import { ServerDot } from './ServerDot';
import './activity.css';

const STROKE = 1.5;
const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring';
/** Same surface as the toasts: a notice here is a toast you can come back to. */
const CARD = 'activity-card pointer-events-auto w-[22rem] border border-border bg-background p-3 text-[13px] shadow-[0_12px_32px_rgb(0_0_0/0.12),0_2px_6px_rgb(0_0_0/0.05)]';
const ACTION = cn('mt-2 inline-flex h-7 items-center gap-1.5 border border-border px-2.5 text-[12px] font-medium transition-transform duration-150 ease-out hover:bg-muted active:scale-[0.96]', FOCUS);
const LONG_TITLE = 120;
/** Stagger (≤ 6 × 30ms) + 220ms entrance. */
const SETTLE_MS = 420;
/** Cards rendered per opening; the rest behind "Show N more" (a 1,000-warning build stays light). */
const PAGE = 40;
/** Notices count as seen once the stack has been open for a moment. */
const READ_AFTER_MS = 1200;

const TONE: Record<ToastTone, { icon: LucideIcon; color: string }> = {
  success: { icon: CircleCheckIcon, color: 'text-success' },
  warning: { icon: TriangleAlertIcon, color: 'text-warning' },
  error: { icon: CircleAlertIcon, color: 'text-error' },
  info: { icon: InfoIcon, color: 'text-muted-foreground' },
};

function ToneIcon({ tone }: { tone: ToastTone }) {
  const { icon: Icon, color } = TONE[tone];
  return <Icon aria-hidden strokeWidth={STROKE} className={cn('mt-0.5 size-4 shrink-0', color)} />;
}

function Card({ index, tone, onDismiss, children }: { index: number; tone?: ToastTone; onDismiss?: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <li className={CARD} style={{ '--i': index } as CSSProperties}>
      <div className="flex gap-2.5">
        {tone && <ToneIcon tone={tone} />}
        <div className="min-w-0 flex-1">{children}</div>
        {onDismiss && (
          <button type="button" aria-label={t('status.dismiss')} onClick={onDismiss} className={cn('-mt-1 -mr-1 grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground', FOCUS)}>
            <XIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
          </button>
        )}
      </div>
    </li>
  );
}

function FileChip({ path, line }: { path: string; line: number | null }) {
  const { i18n } = useTranslation();
  return (
    <span className="inline-flex h-5 max-w-full min-w-0 items-center bg-foreground/[0.05] px-1.5 font-mono text-[11px] text-muted-foreground" title={line === null ? path : `${path}:${line}`}>
      <MiddleTruncate text={path} tail={16} />
      {line !== null && <span className="shrink-0 tabular-nums">:{formatNumber(line, i18n.language)}</span>}
    </span>
  );
}

function useAgo() {
  const { t, i18n } = useTranslation();
  const [now] = useState(() => Date.now());
  const rtf = new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto', style: 'short' });
  return (at: number) => {
    const minutes = Math.min(0, Math.round((at - now) / 60_000));
    if (Math.abs(minutes) < 1) return t('status.now');
    if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
    if (Math.abs(minutes) < 24 * 60) return rtf.format(Math.round(minutes / 60), 'hour');
    return rtf.format(Math.round(minutes / (24 * 60)), 'day');
  };
}

function ProblemCard({ problem, index, currentProjectId, onLeave }: { problem: AppProblem; index: number; currentProjectId: string | null; onLeave: () => void }) {
  const { t, i18n } = useTranslation();
  const dismiss = useActivityStore((s) => s.dismissProblem);
  const showPanelTab = useLayoutStore((s) => s.showPanelTab);
  const found = explain(problem.message, problem.raw);
  // Amounts in the user's locale ("12,4 pt" in Spanish).
  const explained = found && found.params.amount ? { ...found, params: { ...found.params, amount: formatNumber(Number(found.params.amount), i18n.language) } } : found;
  // Every placeholder any explanation may use, so one typed call fits all codes.
  const vars = { command: '', key: '', amount: '', file: '', name: '', begin: '', end: '', tool: '', ...explained?.params };
  const title = explained ? t(`explain.${explained.code}.title`, vars).replace(/:\s*$/, '') : problem.message;
  // Unknown messages can be 500 characters: clamp the title, the full text stays under "LaTeX message".
  const long = !explained && title.length > LONG_TITLE;
  return (
    <Card index={index} tone={problem.severity} onDismiss={() => dismiss(problem.id)}>
      <p className={cn('font-medium text-balance', long && 'line-clamp-3')} title={long ? title : undefined}>
        {title}
      </p>
      {explained && <p className="mt-0.5 text-[12px] text-pretty text-muted-foreground">{t(`explain.${explained.code}.hint`, vars)}</p>}
      <p className="mt-1.5 truncate text-[12px] text-muted-foreground" title={problem.projectName}>
        {problem.projectName}
      </p>
      {problem.path && (
        <div className="mt-1 flex min-w-0">
          <FileChip path={problem.path} line={problem.line} />
        </div>
      )}
      {(explained || long) && (
        <details className="group/raw mt-1.5">
          <summary className={cn('flex w-fit list-none items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden', FOCUS)}>
            <ChevronRightIcon aria-hidden strokeWidth={STROKE} className="size-3 transition-transform duration-150 ease-out group-open/raw:rotate-90" />
            {t('status.latexMessage')}
          </summary>
          <pre className="mt-1.5 max-h-32 overflow-auto bg-foreground/[0.04] px-2 py-1.5 font-mono text-[11.5px] whitespace-pre-wrap">{problem.raw || problem.message}</pre>
        </details>
      )}
      {problem.projectId === currentProjectId ? (
        <button
          type="button"
          onClick={() => {
            showPanelTab(PANEL_TABS.PROBLEMS);
            onLeave();
          }}
          className={ACTION}
        >
          {t('status.viewInProblems')}
        </button>
      ) : (
        <Link to="/projects/$projectId" params={{ projectId: problem.projectId }} onClick={onLeave} className={ACTION}>
          {t('status.openProject')}
        </Link>
      )}
    </Card>
  );
}

function ServerCard({ index }: { index: number }) {
  const { t } = useTranslation();
  const server = useServerStatus();
  const { latency, measure } = useServerLatency();
  useEffect(() => {
    void measure();
  }, [measure]);
  return (
    <Card index={index}>
      <p className="flex items-center gap-2 font-medium">
        <ServerDot state={server.state} className="size-2" />
        {t(`status.server.${server.state}`)}
      </p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">{t(`status.serverDetail.${server.state}`)}</p>
      <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12px] text-muted-foreground tabular-nums">
        <span className="font-mono">{serverHost()}</span>
        {latency !== null && <span>{t('status.latency', { ms: latency })}</span>}
        {server.version && <span>{t('status.version', { version: server.version })}</span>}
      </p>
      <button type="button" onClick={() => void measure()} className={ACTION}>
        <RefreshCwIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
        {t('status.checkAgain')}
      </button>
    </Card>
  );
}

const FILTERS: ActivityFilter[] = [ACTIVITY_FILTERS.ALL, ACTIVITY_FILTERS.PROBLEMS, ACTIVITY_FILTERS.NOTIFICATIONS, ACTIVITY_FILTERS.SERVER];

function Stack() {
  const { t, i18n } = useTranslation();
  const filter = useActivityStore((s) => s.filter);
  const setFilter = useActivityStore((s) => s.setFilter);
  const close = useActivityStore((s) => s.close);
  const dismissed = useActivityStore((s) => s.dismissed);
  const problems = useAppProblems().filter((p) => !dismissed.has(p.id));
  const counts = countProblems(problems);
  const notifications = useNotificationStore((s) => s.items);
  const dismissNotification = useNotificationStore((s) => s.dismiss);
  const markAllRead = useNotificationStore((s) => s.markAllRead);
  const unread = useUnreadCount();
  const server = useServerStatus();
  const ago = useAgo();
  const currentProjectId = useRouterState({ select: (s) => /^\/projects\/([^/]+)$/.exec(s.location.pathname)?.[1] ?? null });
  const ref = useRef<HTMLElement>(null);
  const [limit, setLimit] = useState(PAGE);
  // The entrance plays once per opening; after it, filter switches and new cards appear instantly.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(true), SETTLE_MS);
    return () => window.clearTimeout(id);
  }, []);

  // Focus the active filter; Escape closes and focus returns to the status bar. Open toasts fold in.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();
    useToastStore.getState().clear();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      back?.focus?.();
    };
  }, [close]);

  const showsNotices = filter === ACTIVITY_FILTERS.ALL || filter === ACTIVITY_FILTERS.NOTIFICATIONS;
  useEffect(() => {
    if (!showsNotices) return;
    const id = window.setTimeout(markAllRead, READ_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [showsNotices, markAllRead]);

  const show = (f: ActivityFilter) => filter === ACTIVITY_FILTERS.ALL || filter === f;
  const cards: ReactNode[] = [];
  let index = 1;
  if (filter === ACTIVITY_FILTERS.SERVER || (filter === ACTIVITY_FILTERS.ALL && server.state !== SERVER_STATES.OK)) cards.push(<ServerCard key="server" index={index++} />);
  if (show(ACTIVITY_FILTERS.PROBLEMS)) for (const p of problems) cards.push(<ProblemCard key={p.id} problem={p} index={index++} currentProjectId={currentProjectId} onLeave={close} />);
  if (show(ACTIVITY_FILTERS.NOTIFICATIONS)) {
    for (const n of notifications) {
      cards.push(
        <Card key={`n${n.id}`} index={index++} tone={n.tone} onDismiss={() => dismissNotification(n.id)}>
          <p className="flex items-baseline gap-2">
            <span className={cn('line-clamp-3 min-w-0 flex-1 text-balance', !n.read && 'font-medium')} title={n.title}>
              {n.title}
            </span>
            <time dateTime={new Date(n.at).toISOString()} className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">
              {ago(n.at)}
            </time>
          </p>
          {(n.scope || n.description) && (
            <p className="mt-0.5 line-clamp-2 text-[12px] text-pretty text-muted-foreground tabular-nums" title={[n.scope, n.description].filter(Boolean).join(' · ')}>
              {[n.scope, n.description].filter(Boolean).join(' · ')}
            </p>
          )}
          {n.action && (
            <button
              type="button"
              onClick={() => {
                n.action?.run();
                close();
              }}
              className={ACTION}
            >
              {n.action.label}
            </button>
          )}
        </Card>,
      );
    }
  }

  const badge: Record<ActivityFilter, number> = { all: 0, problems: problems.length, notifications: unread, server: 0 };
  return (
    <section ref={ref} aria-label={t('status.activity')} data-settled={settled || undefined} className="activity-stack pointer-events-none absolute right-4 bottom-4 z-40 flex max-h-[min(34rem,calc(100%-2rem))] flex-col items-end gap-2">
      <div className={cn(CARD, 'flex items-center gap-1 p-1')} style={{ '--i': 0 } as CSSProperties}>
        <div role="group" aria-label={t('status.filters.label')} className="flex flex-1 gap-0.5">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn('flex h-7 items-center gap-1 px-2 text-[12px] text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/[0.06] aria-pressed:text-foreground', FOCUS)}
            >
              {t(`status.filters.${f}`)}
              {badge[f] > 0 && <span className="text-[11px] tabular-nums opacity-70">{formatNumber(badge[f], i18n.language)}</span>}
            </button>
          ))}
        </div>
        <button type="button" onClick={close} aria-label={t('status.close')} className={cn('grid size-7 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground', FOCUS)}>
          <XIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        </button>
      </div>
      <ul aria-label={t('status.summary', { errors: counts.error, warnings: counts.warning, unread })} className="flex min-h-0 flex-col gap-2 overflow-y-auto p-px [scrollbar-width:thin]">
        {cards.slice(0, limit)}
        {cards.length > limit && (
          <li className="pointer-events-auto flex w-[22rem] justify-center">
            <button type="button" onClick={() => setLimit((l) => l + PAGE)} className={cn(ACTION, 'mt-0 bg-background')}>
              {t('status.showMore', { count: cards.length - limit })}
            </button>
          </li>
        )}
        {!cards.length && (
          <li className={cn(CARD, 'text-center text-muted-foreground')} style={{ '--i': 1 } as CSSProperties}>
            {t('status.upToDate')}
          </li>
        )}
      </ul>
    </section>
  );
}

/**
 * Activity stack (chosen "Pila"): problems of every project, the notification log and the server,
 * as toast-like cards bottom-right of the content. Opened from the status bar; mount inside a
 * `relative` container that ends above the bar.
 */
export function ActivityStack() {
  const open = useActivityStore((s) => s.open);
  return open ? <Stack /> : null;
}
