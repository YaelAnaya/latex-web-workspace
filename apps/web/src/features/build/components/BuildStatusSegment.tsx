import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleSlashIcon, ClockAlertIcon, ServerOffIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { BUILD_PHASES, BUILD_TONES, PDF_FRESHNESS, type BuildStatusView } from '../lib/build-state';

const TONE_CLASS = {
  [BUILD_TONES.NEUTRAL]: '',
  [BUILD_TONES.PROGRESS]: 'text-foreground',
  [BUILD_TONES.SUCCESS]: 'text-success',
  [BUILD_TONES.WARNING]: 'text-warning',
  [BUILD_TONES.ERROR]: 'text-error',
} as const;

function PhaseIcon({ status }: { status: BuildStatusView }) {
  if (status.busy) return <Spinner aria-hidden className="size-3" />;
  switch (status.phase) {
    case BUILD_PHASES.FAILED:
    case BUILD_PHASES.INTERRUPTED:
      return <CircleAlertIcon aria-hidden className="size-3.5" />;
    case BUILD_PHASES.CANCELED:
      return <CircleSlashIcon aria-hidden className="size-3.5" />;
    case BUILD_PHASES.SUCCEEDED:
      return status.freshness === PDF_FRESHNESS.STALE ? <ClockAlertIcon aria-hidden className="size-3.5" /> : <CircleCheckIcon aria-hidden className="size-3.5" />;
    default:
      return <CircleDashedIcon aria-hidden className="size-3.5" />;
  }
}

/**
 * Status-bar build segment: phase (icon + text, never colour alone) and PDF
 * freshness. Clicking opens the Build log. Only the phase is announced
 * (aria-live), never log lines (UX brief §5).
 */
export function BuildStatusSegment({ status }: { status: BuildStatusView }) {
  const { t } = useTranslation();
  const showPanelTab = useLayoutStore((s) => s.showPanelTab);
  const phase = t(`build.phase.${status.phase}`);
  const freshness =
    status.busy || status.freshness === PDF_FRESHNESS.NONE
      ? null
      : status.freshness === PDF_FRESHNESS.STALE
        ? t('build.status.pdfStale')
        : t('build.status.pdfFresh');

  return (
    <span className="flex h-full items-center">
      {status.workerDown && (
        <span className="flex h-full items-center gap-1 px-2 text-warning" title={t('build.status.workerDownDescription')}>
          <ServerOffIcon aria-hidden className="size-3.5" />
          {t('build.status.workerDown')}
        </span>
      )}
      <button
        type="button"
        onClick={() => showPanelTab(PANEL_TABS.BUILD_LOG)}
        title={t('build.status.open')}
        className={cn('flex h-full items-center gap-1 rounded-sm px-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring', TONE_CLASS[status.tone])}
      >
        <PhaseIcon status={status} />
        <span aria-live="polite">{phase}</span>
        {freshness && <span className="text-muted-foreground">· {freshness}</span>}
      </button>
    </span>
  );
}
