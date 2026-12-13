import { clamp } from '@/lib/clamp';

export const ZOOM = { MIN: 0.5, MAX: 4, STEP: 0.1 } as const;
export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export const FIT = { WIDTH: 'fit-width', PAGE: 'fit-page' } as const;
export type FitMode = (typeof FIT)[keyof typeof FIT];
export type ZoomSetting = FitMode | number;

/** Unscaled page size (PDF points, after /Rotate) */
export interface PageSize {
  width: number;
  height: number;
}

export interface PageLayout {
  /** Top offset of each page (CSS px) */
  offsets: number[];
  heights: number[];
  widths: number[];
  totalHeight: number;
}

export const PAGE_GAP = 12;
export const PAGE_PADDING = 16;

export const clampZoom = (scale: number) => clamp(scale, ZOOM.MIN, ZOOM.MAX);

export function resolveScale(setting: ZoomSetting, page: PageSize | undefined, container: { width: number; height: number }): number {
  if (typeof setting === 'number') return clampZoom(setting);
  if (!page || page.width <= 0 || page.height <= 0) return 1;
  const availW = Math.max(1, container.width - PAGE_PADDING * 2);
  const availH = Math.max(1, container.height - PAGE_PADDING * 2);
  const byWidth = availW / page.width;
  if (setting === FIT.WIDTH) return clampZoom(byWidth);
  return clampZoom(Math.min(byWidth, availH / page.height));
}

/** Next preset step in a direction, starting from the current effective scale. */
export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_PRESETS.find((z) => z > current + 1e-6) ?? ZOOM.MAX;
  return [...ZOOM_PRESETS].reverse().find((z) => z < current - 1e-6) ?? ZOOM.MIN;
}

export function computeLayout(sizes: readonly PageSize[], scale: number, gap = PAGE_GAP, padding = PAGE_PADDING): PageLayout {
  const offsets: number[] = [];
  const heights: number[] = [];
  const widths: number[] = [];
  let y = padding;
  for (const size of sizes) {
    offsets.push(y);
    const h = Math.round(size.height * scale);
    heights.push(h);
    widths.push(Math.round(size.width * scale));
    y += h + gap;
  }
  return { offsets, heights, widths, totalHeight: sizes.length ? y - gap + padding : 0 };
}

/** Index of the page containing `y` (binary search); clamped to valid pages. */
export function pageIndexAt(layout: PageLayout, y: number): number {
  const { offsets } = layout;
  if (offsets.length === 0) return 0;
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((offsets[mid] ?? 0) <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Pages intersecting the viewport, expanded by `overscan` pages each side (0-based, inclusive). */
export function visibleRange(layout: PageLayout, scrollTop: number, viewportHeight: number, overscan = 1): { start: number; end: number } {
  const n = layout.offsets.length;
  if (n === 0) return { start: 0, end: -1 };
  const first = pageIndexAt(layout, scrollTop);
  const last = pageIndexAt(layout, scrollTop + Math.max(0, viewportHeight - 1));
  return { start: Math.max(0, first - overscan), end: Math.min(n - 1, last + overscan) };
}

/** Clamp a 0-based page index to a document with `numPages` pages. */
export function clampPageIndex(index: number, numPages: number): number {
  if (numPages <= 0) return 0;
  return clamp(Math.trunc(index), 0, numPages - 1);
}

/** Scroll anchor that survives zoom changes and PDF reloads. */
export interface ScrollAnchor {
  pageIndex: number;
  /** 0..1 position inside the page */
  fraction: number;
}

export function captureAnchor(layout: PageLayout, scrollTop: number): ScrollAnchor {
  const pageIndex = pageIndexAt(layout, scrollTop);
  const top = layout.offsets[pageIndex] ?? 0;
  const height = layout.heights[pageIndex] ?? 1;
  return { pageIndex, fraction: clamp((scrollTop - top) / Math.max(1, height), 0, 1) };
}

export function anchorToScrollTop(layout: PageLayout, anchor: ScrollAnchor): number {
  const index = clampPageIndex(anchor.pageIndex, layout.offsets.length);
  const top = layout.offsets[index] ?? 0;
  const height = layout.heights[index] ?? 0;
  // A page that no longer exists maps to the top of the last page.
  const fraction = index === anchor.pageIndex ? anchor.fraction : 0;
  return Math.max(0, top + fraction * height);
}

/**
 * The document point under the pointer while zooming: the page it is on, where inside that page
 * (fractions of the page size, unclamped so the gaps map to themselves) and where the pointer is
 * inside the scroll viewport. After the new layout is committed, `zoomAnchorToScroll` gives the
 * scroll offsets that put the same document point back under the pointer.
 */
export interface ZoomAnchor {
  pageIndex: number;
  fx: number;
  fy: number;
  px: number;
  py: number;
}

export interface ScrollMetrics {
  scrollLeft: number;
  scrollTop: number;
  /** Width of the scrollable content (pages are centred inside it). */
  scrollWidth: number;
}

export function captureZoomAnchor(layout: PageLayout, scroll: ScrollMetrics, pointer: { x: number; y: number }): ZoomAnchor | null {
  if (layout.offsets.length === 0) return null;
  const docY = scroll.scrollTop + pointer.y;
  const pageIndex = pageIndexAt(layout, docY);
  const width = layout.widths[pageIndex] ?? 0;
  const height = layout.heights[pageIndex] ?? 0;
  if (width <= 0 || height <= 0) return null;
  const pageLeft = (scroll.scrollWidth - width) / 2;
  return {
    pageIndex,
    fx: (scroll.scrollLeft + pointer.x - pageLeft) / width,
    fy: (docY - (layout.offsets[pageIndex] ?? 0)) / height,
    px: pointer.x,
    py: pointer.y,
  };
}

export function zoomAnchorToScroll(layout: PageLayout, anchor: ZoomAnchor, scrollWidth: number): { left: number; top: number } {
  const index = clampPageIndex(anchor.pageIndex, layout.offsets.length);
  const width = layout.widths[index] ?? 0;
  const height = layout.heights[index] ?? 0;
  const pageLeft = (scrollWidth - width) / 2;
  return {
    left: Math.max(0, pageLeft + anchor.fx * width - anchor.px),
    top: Math.max(0, (layout.offsets[index] ?? 0) + anchor.fy * height - anchor.py),
  };
}

/** Multiplicative wheel/pinch zoom (Chrome reports pinch as ctrl+wheel): notches step ~10 %, pinch sends many small deltas. */
export function wheelZoomScale(current: number, deltaY: number): number {
  const k = Math.abs(deltaY) >= 50 ? 0.001 : 0.01;
  return clampZoom(current * Math.exp(-deltaY * k));
}
