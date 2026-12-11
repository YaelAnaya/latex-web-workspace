import { describe, expect, it } from 'vitest';
import { BUILD_STATUSES, type Build, type BuildStatus } from '@/lib/api-contract';
import {
  BUILD_PHASES,
  BUILD_TONES,
  canCancel,
  currentBuild,
  deriveBuildStatus,
  isActiveStatus,
  PDF_FRESHNESS,
  pdfFreshness,
  phaseOf,
} from './build-state';

const build = (status: BuildStatus, id = 'b1'): Build => ({
  id,
  projectId: 'p',
  rootTex: 'main.tex',
  engine: 'pdflatex',
  status,
  trigger: 'manual',
  sourceLabel: 'saved',
  createdAt: '2026-12-10T00:00:00Z',
  logTruncated: false,
  coalesced: false,
});

describe('build state machine → UI phase', () => {
  it.each([
    [BUILD_STATUSES.QUEUED, BUILD_PHASES.QUEUED, true],
    [BUILD_STATUSES.PREPARING, BUILD_PHASES.RUNNING, true],
    [BUILD_STATUSES.RUNNING, BUILD_PHASES.RUNNING, true],
    [BUILD_STATUSES.VALIDATING, BUILD_PHASES.RUNNING, true],
    [BUILD_STATUSES.CANCELING, BUILD_PHASES.CANCELING, true],
    [BUILD_STATUSES.SUCCEEDED, BUILD_PHASES.SUCCEEDED, false],
    [BUILD_STATUSES.FAILED, BUILD_PHASES.FAILED, false],
    [BUILD_STATUSES.CANCELED, BUILD_PHASES.CANCELED, false],
    [BUILD_STATUSES.INTERRUPTED, BUILD_PHASES.INTERRUPTED, false],
  ])('%s → %s (active=%s)', (status, phase, active) => {
    expect(phaseOf(build(status))).toBe(phase);
    expect(isActiveStatus(status)).toBe(active);
  });

  it('is idle without builds', () => {
    expect(phaseOf(null)).toBe(BUILD_PHASES.IDLE);
    expect(currentBuild([])).toBeNull();
  });

  it('cancel is offered while queued/running, not while already canceling or finished', () => {
    expect(canCancel(build('queued'))).toBe(true);
    expect(canCancel(build('validating'))).toBe(true);
    expect(canCancel(build('canceling'))).toBe(false);
    expect(canCancel(build('failed'))).toBe(false);
    expect(canCancel(null)).toBe(false);
  });

  it('follows the newest active build, else the newest one', () => {
    expect(currentBuild([build('succeeded', 'new'), build('running', 'old')])?.id).toBe('old');
    expect(currentBuild([build('failed', 'new'), build('succeeded', 'old')])?.id).toBe('new');
  });
});

describe('PDF freshness', () => {
  it('is none without an artifact, stale when the server says so or buffers are dirty', () => {
    expect(pdfFreshness({ artifact: null, dirtyCount: 3 })).toBe(PDF_FRESHNESS.NONE);
    expect(pdfFreshness({ artifact: { stale: false }, dirtyCount: 0 })).toBe(PDF_FRESHNESS.FRESH);
    expect(pdfFreshness({ artifact: { stale: true }, dirtyCount: 0 })).toBe(PDF_FRESHNESS.STALE);
    expect(pdfFreshness({ artifact: { stale: false }, dirtyCount: 1 })).toBe(PDF_FRESHNESS.STALE);
  });
});

describe('status bar view model', () => {
  it('running build: progress tone, busy, cancellable', () => {
    const view = deriveBuildStatus({ build: build('running'), artifact: { stale: false }, dirtyCount: 0, workerAvailable: true });
    expect(view).toMatchObject({ phase: 'running', tone: BUILD_TONES.PROGRESS, busy: true, canCancel: true, workerDown: false });
  });

  it('failed build keeps an error tone even with a previous valid PDF', () => {
    const view = deriveBuildStatus({ build: build('failed'), artifact: { stale: true }, dirtyCount: 0, workerAvailable: true });
    expect(view.tone).toBe(BUILD_TONES.ERROR);
    expect(view.freshness).toBe(PDF_FRESHNESS.STALE);
  });

  it('succeeded + fresh → success; succeeded + dirty → warning', () => {
    expect(deriveBuildStatus({ build: build('succeeded'), artifact: { stale: false }, dirtyCount: 0, workerAvailable: true }).tone).toBe(BUILD_TONES.SUCCESS);
    expect(deriveBuildStatus({ build: build('succeeded'), artifact: { stale: false }, dirtyCount: 2, workerAvailable: true }).tone).toBe(BUILD_TONES.WARNING);
  });

  it('reports the worker as down only when the API says so', () => {
    expect(deriveBuildStatus({ build: null, artifact: null, dirtyCount: 0, workerAvailable: false }).workerDown).toBe(true);
    expect(deriveBuildStatus({ build: null, artifact: null, dirtyCount: 0, workerAvailable: undefined }).workerDown).toBe(false);
  });
});
