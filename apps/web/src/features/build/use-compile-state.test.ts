import { describe, expect, it } from 'vitest';
import { BUILD_PHASES, BUILD_TONES, PDF_FRESHNESS, type BuildStatusView } from './lib/build-state';
import { compileState } from './use-compile-state';

const view = (over: Partial<BuildStatusView>): BuildStatusView => ({
  phase: BUILD_PHASES.SUCCEEDED,
  freshness: PDF_FRESHNESS.FRESH,
  tone: BUILD_TONES.SUCCESS,
  busy: false,
  canCancel: false,
  workerDown: false,
  ...over,
});

describe('compileState', () => {
  it('is ok for a fresh successful build and warn when it left warnings', () => {
    expect(compileState(view({}), false, 0)).toBe('ok');
    expect(compileState(view({}), false, 2)).toBe('warn');
  });

  it('asks for a build when the PDF is stale, missing, canceled or never built', () => {
    expect(compileState(view({ freshness: PDF_FRESHNESS.STALE }), false, 0)).toBe('stale');
    expect(compileState(view({ freshness: PDF_FRESHNESS.NONE }), false, 0)).toBe('stale');
    expect(compileState(view({ phase: BUILD_PHASES.CANCELED }), false, 0)).toBe('stale');
    expect(compileState(view({ phase: BUILD_PHASES.IDLE, freshness: PDF_FRESHNESS.NONE }), false, 0)).toBe('stale');
  });

  it('shows errors for failed and interrupted builds, busy while running or starting', () => {
    expect(compileState(view({ phase: BUILD_PHASES.FAILED }), false, 0)).toBe('error');
    expect(compileState(view({ phase: BUILD_PHASES.INTERRUPTED }), false, 0)).toBe('error');
    expect(compileState(view({ phase: BUILD_PHASES.RUNNING, busy: true }), false, 0)).toBe('busy');
    expect(compileState(view({ phase: BUILD_PHASES.FAILED }), true, 0)).toBe('busy');
  });
});
