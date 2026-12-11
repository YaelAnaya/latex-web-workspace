import { describe, expect, it } from 'vitest';
import {
  anchorToScrollTop,
  captureAnchor,
  clampPageIndex,
  computeLayout,
  FIT,
  PAGE_GAP,
  PAGE_PADDING,
  pageIndexAt,
  resolveScale,
  stepZoom,
  visibleRange,
} from './layout';

const letter = { width: 612, height: 792 };

describe('page layout and virtualisation', () => {
  const layout = computeLayout(Array.from({ length: 10 }, () => letter), 1);

  it('stacks pages with gap and padding', () => {
    expect(layout.offsets[0]).toBe(PAGE_PADDING);
    expect(layout.offsets[1]).toBe(PAGE_PADDING + 792 + PAGE_GAP);
    expect(layout.totalHeight).toBe(PAGE_PADDING * 2 + 10 * 792 + 9 * PAGE_GAP);
  });

  it('finds the page at a scroll offset', () => {
    expect(pageIndexAt(layout, 0)).toBe(0);
    expect(pageIndexAt(layout, layout.offsets[3]!)).toBe(3);
    expect(pageIndexAt(layout, layout.offsets[3]! - 1)).toBe(2);
    expect(pageIndexAt(layout, 1e9)).toBe(9);
  });

  it('renders only visible pages ± 1', () => {
    expect(visibleRange(layout, 0, 600)).toEqual({ start: 0, end: 1 });
    const mid = layout.offsets[5]! + 10;
    expect(visibleRange(layout, mid, 600)).toEqual({ start: 4, end: 6 });
    expect(visibleRange(layout, layout.totalHeight, 600)).toEqual({ start: 8, end: 9 });
    expect(visibleRange(computeLayout([], 1), 0, 600)).toEqual({ start: 0, end: -1 });
  });

  it('handles mixed page sizes (landscape page)', () => {
    const mixed = computeLayout([letter, { width: 792, height: 612 }, letter], 2);
    expect(mixed.heights).toEqual([1584, 1224, 1584]);
    expect(mixed.widths[1]).toBe(1584);
  });
});

describe('zoom', () => {
  it('fits width and page within 50–400%', () => {
    expect(resolveScale(FIT.WIDTH, letter, { width: 612 + PAGE_PADDING * 2, height: 500 })).toBeCloseTo(1);
    expect(resolveScale(FIT.PAGE, letter, { width: 2000, height: 792 / 2 + PAGE_PADDING * 2 })).toBeCloseTo(0.5);
    expect(resolveScale(FIT.WIDTH, letter, { width: 100000, height: 500 })).toBe(4);
    expect(resolveScale(FIT.PAGE, letter, { width: 10, height: 10 })).toBe(0.5);
    expect(resolveScale(7, letter, { width: 1, height: 1 })).toBe(4);
    expect(resolveScale(FIT.WIDTH, undefined, { width: 1, height: 1 })).toBe(1);
  });

  it('steps through presets', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.75);
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(4, 1)).toBe(4);
    expect(stepZoom(0.5, -1)).toBe(0.5);
  });
});

describe('scroll position across reloads', () => {
  it('restores the same page and fraction after a reload', () => {
    const before = computeLayout(Array.from({ length: 8 }, () => letter), 1);
    const scrollTop = before.offsets[4]! + 396; // middle of page 5
    const anchor = captureAnchor(before, scrollTop);
    expect(anchor).toEqual({ pageIndex: 4, fraction: 0.5 });
    const zoomed = computeLayout(Array.from({ length: 8 }, () => letter), 2);
    expect(anchorToScrollTop(zoomed, anchor)).toBe(zoomed.offsets[4]! + 792);
  });

  it('clamps the page index when the new PDF has fewer pages', () => {
    const shorter = computeLayout(Array.from({ length: 3 }, () => letter), 1);
    expect(anchorToScrollTop(shorter, { pageIndex: 6, fraction: 0.8 })).toBe(shorter.offsets[2]);
    expect(clampPageIndex(6, 3)).toBe(2);
    expect(clampPageIndex(-2, 3)).toBe(0);
    expect(clampPageIndex(1.7, 3)).toBe(1);
    expect(clampPageIndex(5, 0)).toBe(0);
  });
});
