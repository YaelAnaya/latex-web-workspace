import { ArrowDownToLineIcon, CopyIcon, TerminalSquareIcon, TriangleAlertIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Spinner } from '@/components/ui/spinner';
import { Toggle } from '@/components/ui/toggle';
import type { Build } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { isActiveStatus, phaseOf } from '../lib/build-state';
import { useBuildLog } from '../use-build-log';

/** Build log tab (FR-09): incremental by offset, optional follow-tail, truncation notice, copy. */
export function BuildLogPanel({ projectId, build, notify }: { projectId: string; build: Build | null; notify: (message: string) => void }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const active = !!build && isActiveStatus(build.status);
  const log = useBuildLog(projectId, build?.id ?? null, active);
  const [follow, setFollow] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the tail in view while following (DOM sync only).
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (follow && el) el.scrollTop = el.scrollHeight;
  }, [follow, log.text]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(log.text);
      notify(t('build.log.copied'));
    } catch {
      notify(t('build.log.copyFailed'));
    }
  };

  if (!build) {
    return (
      <p className="flex items-center gap-2 px-3 py-2 text-[13px] text-muted-foreground">
        <TerminalSquareIcon aria-hidden className="size-4" />
        {t('build.log.empty')}
      </p>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-[12px] text-muted-foreground">
        {active && <Spinner aria-hidden className="size-3" />}
        <span className="text-foreground">{t(`build.phase.${phaseOf(build)}`)}</span>
        <span className="truncate font-mono">
          {t(`workspace.status.engine.${build.engine}`)} · {build.rootTex} · {t(`build.log.trigger.${build.trigger}`)}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          <Toggle size="sm" pressed={follow} onPressedChange={setFollow} className="h-6 text-[12px]">
            <ArrowDownToLineIcon aria-hidden />
            {t('build.log.follow')}
          </Toggle>
          <IconButton label={t('build.log.copy')} size="icon-xs" disabled={!log.text} onClick={() => void copy()}>
            <CopyIcon />
          </IconButton>
        </div>
      </div>
      {log.truncated && (
        <p role="status" className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1 text-[12px] text-warning">
          <TriangleAlertIcon aria-hidden className="size-3.5" />
          {t('build.log.truncated')}
        </p>
      )}
      {log.error != null && (
        <p role="alert" className="shrink-0 px-3 py-1 text-[12px] text-error">
          {t('build.log.loadFailed')} {errorMessage(log.error)}
        </p>
      )}
      <div
        ref={scrollRef}
        onWheel={(e) => {
          // Scrolling up by hand pauses follow; the toggle turns it back on.
          if (e.deltaY < 0 && follow) setFollow(false);
        }}
        className="min-h-0 flex-1 overflow-auto"
        role="log"
        aria-label={t('build.log.label')}
        aria-live="off"
        tabIndex={0}
      >
        {log.text ? (
          <pre className="px-3 py-2 font-mono text-[12px] leading-[1.45] whitespace-pre-wrap select-text">{log.text}</pre>
        ) : (
          <p className="px-3 py-2 text-[13px] text-muted-foreground">{active || !log.loaded ? t('build.log.waiting') : t('build.log.empty')}</p>
        )}
      </div>
    </div>
  );
}
