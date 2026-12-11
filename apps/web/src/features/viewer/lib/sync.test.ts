import { Text } from '@codemirror/state';
import { ApiError } from '@latexws/api-client';
import { describe, expect, it } from 'vitest';
import { createViewport } from './coordinates';
import {
  checkInverseTarget,
  INVERSE_BLOCKS,
  inverseRequestFromClick,
  isInverseSyncClick,
  planForwardSync,
  SYNC_ACTIONS,
  SYNC_ISSUE_ACTION,
  SYNC_ISSUES,
  syncIssueOf,
} from './sync';

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

describe('forward sync request', () => {
  const doc = Text.of(['\\section{Intro}', 'Emoji 😀 then text', 'café']);

  it('sends 0-based line and UTF-16 character with the buffer base hash', () => {
    // Cursor after "Emoji 😀 " on line 1: the emoji is two UTF-16 code units.
    const offset = doc.line(2).from + 'Emoji 😀 '.length;
    const plan = planForwardSync({ path: 'chapters/intro.tex', doc, offset, baseHash: HASH, dirty: false });
    expect(plan).toEqual({
      ok: true,
      request: { direction: 'forward', path: 'chapters/intro.tex', position: { line: 1, character: 9 }, diskHash: HASH },
    });
  });

  it('clamps the cursor to the document', () => {
    const plan = planForwardSync({ path: 'main.tex', doc, offset: 10_000, baseHash: HASH, dirty: false });
    expect(plan.ok && plan.request.position).toEqual({ line: 2, character: 4 });
  });

  it('refuses a dirty buffer (the PDF was not built from it) and a missing hash', () => {
    expect(planForwardSync({ path: 'main.tex', doc, offset: 0, baseHash: HASH, dirty: true })).toEqual({ ok: false, reason: 'dirty' });
    expect(planForwardSync({ path: 'main.tex', doc, offset: 0, baseHash: '', dirty: false })).toEqual({ ok: false, reason: 'noHash' });
  });
});

describe('inverse sync guard (no misleading jump)', () => {
  const location = { path: 'chapters/intro.tex', position: { line: 3, character: 0 }, diskHash: HASH };

  it('jumps when the buffer is clean and at the build revision', () => {
    expect(checkInverseTarget(location, { baseHash: HASH, dirty: false })).toEqual({ ok: true });
  });

  it('warns when the buffer has unsaved edits, even with the same base', () => {
    expect(checkInverseTarget(location, { baseHash: HASH, dirty: true })).toEqual({ ok: false, reason: INVERSE_BLOCKS.DIRTY });
  });

  it('warns when the file changed since the build', () => {
    expect(checkInverseTarget(location, { baseHash: OTHER, dirty: false })).toEqual({ ok: false, reason: INVERSE_BLOCKS.HASH_MISMATCH });
  });
});

describe('Alt+click → PDF user space', () => {
  // A4 page in points; the page element sits at (100, 50) in the viewport.
  const viewBox = [0, 0, 595.28, 841.89] as const;
  const rectFor = (v: { width: number; height: number }) => ({ left: 100, top: 50, width: v.width, height: v.height });

  it.each([0.5, 1, 2])('zoom %s: maps the click relative to the page rect, bottom-left origin', (scale) => {
    const viewport = createViewport({ viewBox, scale, rotation: 0 });
    const rect = rectFor(viewport);
    // Click 72pt from the left edge and 144pt from the top edge, in CSS pixels at this zoom.
    const request = inverseRequestFromClick(viewport, rect, 2, rect.left + 72 * scale, rect.top + 144 * scale);
    expect(request.direction).toBe('inverse');
    expect(request.page).toBe(2);
    expect(request.x).toBeCloseTo(72, 2);
    expect(request.y).toBeCloseTo(841.89 - 144, 2);
  });

  it('rotation 90: the viewport (not a manual Y flip) maps screen axes back to PDF axes', () => {
    const viewport = createViewport({ viewBox, scale: 1.5, rotation: 90 });
    expect(viewport.width).toBeCloseTo(841.89 * 1.5);
    const rect = rectFor(viewport);
    // A PDF point must round-trip through the rotated viewport.
    const [vx, vy] = viewport.convertToViewportPoint(100, 700);
    const request = inverseRequestFromClick(viewport, rect, 1, rect.left + vx!, rect.top + vy!);
    expect(request.x).toBeCloseTo(100, 2);
    expect(request.y).toBeCloseTo(700, 2);
    // With /Rotate 90 the screen's top-left corner is the PDF origin (bottom-left of the unrotated page).
    const corner = inverseRequestFromClick(viewport, rect, 1, rect.left, rect.top);
    expect(corner.x).toBeCloseTo(0, 2);
    expect(corner.y).toBeCloseTo(0, 2);
  });

  it('uses CSS pixels, not device pixels', () => {
    const viewport = createViewport({ viewBox, scale: 1, rotation: 0 });
    const a = inverseRequestFromClick(viewport, rectFor(viewport), 1, 172, 194);
    // Same click on a HiDPI screen: the CSS rect and client coordinates are identical.
    const b = inverseRequestFromClick(viewport, rectFor(viewport), 1, 172, 194);
    expect(a).toEqual(b);
    expect(a.x).toBeCloseTo(72, 2);
  });

  it('only plain Alt+primary-click triggers inverse sync', () => {
    const base = { altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, button: 0 };
    expect(isInverseSyncClick({ ...base, altKey: true })).toBe(true);
    expect(isInverseSyncClick(base)).toBe(false);
    expect(isInverseSyncClick({ ...base, metaKey: true })).toBe(false);
    expect(isInverseSyncClick({ ...base, ctrlKey: true })).toBe(false);
    expect(isInverseSyncClick({ ...base, altKey: true, shiftKey: true })).toBe(false);
    expect(isInverseSyncClick({ ...base, altKey: true, button: 2 })).toBe(false);
  });
});

describe('sync error mapping', () => {
  const err = (code: string, status: number) => new ApiError({ code, status, detail: code, requestId: null, retryable: status >= 500 });

  it.each([
    ['SYNC_STALE', 409, SYNC_ISSUES.STALE, SYNC_ACTIONS.SAVE_AND_BUILD],
    ['SYNC_UNAVAILABLE', 409, SYNC_ISSUES.UNAVAILABLE, SYNC_ACTIONS.BUILD],
    ['SYNC_PATH_NOT_IN_BUILD', 422, SYNC_ISSUES.NOT_IN_BUILD, SYNC_ACTIONS.BUILD],
    ['WORKER_UNAVAILABLE', 503, SYNC_ISSUES.WORKER, SYNC_ACTIONS.RETRY],
    ['SYNC_TIMEOUT', 503, SYNC_ISSUES.TIMEOUT, SYNC_ACTIONS.RETRY],
    ['SYNC_FAILED', 503, SYNC_ISSUES.FAILED, SYNC_ACTIONS.RETRY],
  ])('%s → %s with action %s', (code, status, issue, action) => {
    expect(syncIssueOf(err(code, status))).toBe(issue);
    expect(SYNC_ISSUE_ACTION[issue]).toBe(action);
  });

  it('unknown errors are generic', () => {
    expect(syncIssueOf(err('SOMETHING', 500))).toBe(SYNC_ISSUES.GENERIC);
    expect(syncIssueOf(new Error('x'))).toBe(SYNC_ISSUES.GENERIC);
  });
});
