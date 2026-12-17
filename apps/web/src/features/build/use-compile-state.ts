import { useTranslation } from 'react-i18next';
import { useBuildDiagnostics } from './api';
import { BUILD_PHASES, PDF_FRESHNESS, type BuildStatusView } from './lib/build-state';

/** What the compile button shows: ✓ up to date, ! warnings, filled = needs a build, tracing = building, red = failed. */
export type CompileState = 'ok' | 'warn' | 'stale' | 'busy' | 'error';

export function compileState(status: BuildStatusView, starting: boolean, warnings: number): CompileState {
  if (status.busy || starting) return 'busy';
  if (status.phase === BUILD_PHASES.FAILED || status.phase === BUILD_PHASES.INTERRUPTED) return 'error';
  if (status.phase !== BUILD_PHASES.SUCCEEDED || status.freshness !== PDF_FRESHNESS.FRESH) return 'stale';
  return warnings > 0 ? 'warn' : 'ok';
}

/** Build warnings of the latest finished build (shared query with the Problems panel). */
export function useBuildWarnings(projectId: string): number {
  const diagnostics = useBuildDiagnostics(projectId);
  return diagnostics.data?.items.filter((d) => d.severity === 'warning').length ?? 0;
}

/** Phase + PDF freshness in words, e.g. "Built · PDF up to date" (never colour alone). */
export function useBuildSummary(status: BuildStatusView): string {
  const { t } = useTranslation();
  const freshness =
    status.busy || status.freshness === PDF_FRESHNESS.NONE ? null : status.freshness === PDF_FRESHNESS.STALE ? t('build.status.pdfStale') : t('build.status.pdfFresh');
  const parts = [t(`build.phase.${status.phase}`), freshness, status.workerDown ? t('build.status.workerDown') : null];
  return parts.filter(Boolean).join(' · ');
}
