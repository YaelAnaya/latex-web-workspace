import { BUILD_STATUSES, type Build, type BuildStatus } from '@/lib/api-contract';

/**
 * UI mapping of the build state machine (TRD §5).
 *
 * The API has nine statuses; the toolbar, status bar and PDF pane only need
 * to know which phase the user is in. `preparing` and `validating` are
 * internal steps of "running" from the user's point of view.
 */
export const BUILD_PHASES = {
  IDLE: 'idle',
  QUEUED: 'queued',
  RUNNING: 'running',
  CANCELING: 'canceling',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELED: 'canceled',
  INTERRUPTED: 'interrupted',
} as const;
export type BuildPhase = (typeof BUILD_PHASES)[keyof typeof BUILD_PHASES];

const PHASE_BY_STATUS: Record<BuildStatus, BuildPhase> = {
  [BUILD_STATUSES.QUEUED]: BUILD_PHASES.QUEUED,
  [BUILD_STATUSES.PREPARING]: BUILD_PHASES.RUNNING,
  [BUILD_STATUSES.RUNNING]: BUILD_PHASES.RUNNING,
  [BUILD_STATUSES.VALIDATING]: BUILD_PHASES.RUNNING,
  [BUILD_STATUSES.CANCELING]: BUILD_PHASES.CANCELING,
  [BUILD_STATUSES.SUCCEEDED]: BUILD_PHASES.SUCCEEDED,
  [BUILD_STATUSES.FAILED]: BUILD_PHASES.FAILED,
  [BUILD_STATUSES.CANCELED]: BUILD_PHASES.CANCELED,
  [BUILD_STATUSES.INTERRUPTED]: BUILD_PHASES.INTERRUPTED,
};

const ACTIVE_STATUSES: ReadonlySet<BuildStatus> = new Set<BuildStatus>([
  BUILD_STATUSES.QUEUED,
  BUILD_STATUSES.PREPARING,
  BUILD_STATUSES.RUNNING,
  BUILD_STATUSES.CANCELING,
  BUILD_STATUSES.VALIDATING,
]);

export const isActiveStatus = (status: BuildStatus): boolean => ACTIVE_STATUSES.has(status);
export const isTerminalStatus = (status: BuildStatus): boolean => !ACTIVE_STATUSES.has(status);

export function phaseOf(build: Pick<Build, 'status'> | null | undefined): BuildPhase {
  return build ? PHASE_BY_STATUS[build.status] : BUILD_PHASES.IDLE;
}

/** A build can be cancelled while queued or running (not once it is already canceling). */
export function canCancel(build: Pick<Build, 'status'> | null | undefined): boolean {
  return !!build && isActiveStatus(build.status) && build.status !== BUILD_STATUSES.CANCELING;
}

/** Newest build first, as returned by `GET P/builds`. */
export function latestBuild(builds: readonly Build[] | undefined): Build | null {
  return builds?.[0] ?? null;
}

/** The build the user is waiting for: the newest active one, else the newest one. */
export function currentBuild(builds: readonly Build[] | undefined): Build | null {
  if (!builds || builds.length === 0) return null;
  return builds.find((b) => isActiveStatus(b.status)) ?? builds[0] ?? null;
}

/* ---------- PDF freshness ---------- */

export const PDF_FRESHNESS = { NONE: 'none', FRESH: 'fresh', STALE: 'stale' } as const;
export type PdfFreshness = (typeof PDF_FRESHNESS)[keyof typeof PDF_FRESHNESS];

export interface FreshnessInput {
  /** `GET P/artifacts/latest` (null = 404 ARTIFACT_NOT_FOUND). */
  artifact: { stale: boolean } | null | undefined;
  /** Unsaved editor buffers right now. */
  dirtyCount: number;
}

/**
 * The PDF is stale when the server says the saved sources differ from its
 * build snapshot, or when the editor has unsaved buffers (APP_FLOW §4, TRD §6).
 */
export function pdfFreshness({ artifact, dirtyCount }: FreshnessInput): PdfFreshness {
  if (!artifact) return PDF_FRESHNESS.NONE;
  return artifact.stale || dirtyCount > 0 ? PDF_FRESHNESS.STALE : PDF_FRESHNESS.FRESH;
}

/* ---------- status bar / toolbar view model ---------- */

export const BUILD_TONES = { NEUTRAL: 'neutral', PROGRESS: 'progress', SUCCESS: 'success', WARNING: 'warning', ERROR: 'error' } as const;
export type BuildTone = (typeof BUILD_TONES)[keyof typeof BUILD_TONES];

export interface BuildStatusView {
  phase: BuildPhase;
  freshness: PdfFreshness;
  tone: BuildTone;
  busy: boolean;
  canCancel: boolean;
  /** The worker heartbeat is not fresh: queued builds will wait. */
  workerDown: boolean;
}

export interface BuildStatusInput extends FreshnessInput {
  build: Build | null;
  workerAvailable: boolean | undefined;
}

export function deriveBuildStatus({ build, artifact, dirtyCount, workerAvailable }: BuildStatusInput): BuildStatusView {
  const phase = phaseOf(build);
  const freshness = pdfFreshness({ artifact, dirtyCount });
  const busy = phase === BUILD_PHASES.QUEUED || phase === BUILD_PHASES.RUNNING || phase === BUILD_PHASES.CANCELING;
  let tone: BuildTone;
  if (busy) tone = BUILD_TONES.PROGRESS;
  else if (phase === BUILD_PHASES.FAILED || phase === BUILD_PHASES.INTERRUPTED) tone = BUILD_TONES.ERROR;
  else if (phase === BUILD_PHASES.CANCELED || freshness === PDF_FRESHNESS.STALE) tone = BUILD_TONES.WARNING;
  else if (phase === BUILD_PHASES.SUCCEEDED && freshness === PDF_FRESHNESS.FRESH) tone = BUILD_TONES.SUCCESS;
  else tone = BUILD_TONES.NEUTRAL;
  return { phase, freshness, tone, busy, canCancel: canCancel(build), workerDown: workerAvailable === false };
}
