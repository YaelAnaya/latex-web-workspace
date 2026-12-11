/**
 * PDF ⇄ screen coordinate helpers for SyncTeX (TRD §6).
 *
 * Backend boxes/points are in *unrotated PDF user space*: 1-based page,
 * origin bottom-left, units = PDF points. The browser works in CSS pixels
 * relative to the page element's bounding rect (not device pixels).
 * Conversion always goes through a PDF.js `PageViewport`
 * (`convertToViewportPoint` / `convertToPdfPoint`), which accounts for
 * scale, /Rotate, crop box offsets and userUnit. Never flip Y by hand.
 */

/** Affine matrix [a, b, c, d, e, f] as used by PDF.js. */
export type Matrix = readonly [number, number, number, number, number, number];

export interface Point {
  x: number;
  y: number;
}

/** Subset of PDF.js PageViewport used here (structural, so tests need no pdf.js). */
export interface ViewportLike {
  readonly width: number;
  readonly height: number;
  convertToViewportPoint(x: number, y: number): number[];
  convertToPdfPoint(x: number, y: number): number[];
}

/** Box in PDF user space; (x, y) is the bottom-left corner. */
export interface PdfBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** CSS-pixel rectangle relative to the page element's top-left corner. */
export interface CssRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfPagePoint extends Point {
  /** 1-based */
  page: number;
}

export function applyTransform(m: Matrix, x: number, y: number): [number, number] {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

export function applyInverseTransform(m: Matrix, x: number, y: number): [number, number] {
  const det = m[0] * m[3] - m[1] * m[2];
  if (det === 0) throw new Error('Singular transform');
  return [
    (x * m[3] - y * m[2] + m[2] * m[5] - m[4] * m[3]) / det,
    (-x * m[1] + y * m[0] + m[4] * m[1] - m[5] * m[0]) / det,
  ];
}

export interface ViewportParams {
  /** Page view box (crop box) [x1, y1, x2, y2] in PDF units. */
  viewBox: readonly [number, number, number, number];
  scale: number;
  /** Multiple of 90. */
  rotation: number;
  offsetX?: number;
  offsetY?: number;
  userUnit?: number;
}

/**
 * Pure re-implementation of the PDF.js `PageViewport` constructor maths
 * (pdfjs-dist 5.x, display_utils.js). Used by tests and by code that must
 * reason about viewports without a loaded page; production code should
 * pass the real `page.getViewport()` object.
 */
export function createViewport(params: ViewportParams): ViewportLike & { transform: Matrix } {
  const { viewBox, offsetX = 0, offsetY = 0, userUnit = 1 } = params;
  const scale = params.scale * userUnit;
  const centerX = (viewBox[2] + viewBox[0]) / 2;
  const centerY = (viewBox[3] + viewBox[1]) / 2;
  let rotation = params.rotation % 360;
  if (rotation < 0) rotation += 360;
  let a: number, b: number, c: number, d: number;
  switch (rotation) {
    case 0:
      [a, b, c, d] = [1, 0, 0, -1];
      break;
    case 90:
      [a, b, c, d] = [0, 1, 1, 0];
      break;
    case 180:
      [a, b, c, d] = [-1, 0, 0, 1];
      break;
    case 270:
      [a, b, c, d] = [0, -1, -1, 0];
      break;
    default:
      throw new Error('Rotation must be a multiple of 90 degrees');
  }
  let offsetCanvasX: number, offsetCanvasY: number, width: number, height: number;
  if (a === 0) {
    offsetCanvasX = Math.abs(centerY - viewBox[1]) * scale + offsetX;
    offsetCanvasY = Math.abs(centerX - viewBox[0]) * scale + offsetY;
    width = (viewBox[3] - viewBox[1]) * scale;
    height = (viewBox[2] - viewBox[0]) * scale;
  } else {
    offsetCanvasX = Math.abs(centerX - viewBox[0]) * scale + offsetX;
    offsetCanvasY = Math.abs(centerY - viewBox[1]) * scale + offsetY;
    width = (viewBox[2] - viewBox[0]) * scale;
    height = (viewBox[3] - viewBox[1]) * scale;
  }
  const transform: Matrix = [
    a * scale,
    b * scale,
    c * scale,
    d * scale,
    offsetCanvasX - a * scale * centerX - c * scale * centerY,
    offsetCanvasY - b * scale * centerX - d * scale * centerY,
  ];
  return {
    width,
    height,
    transform,
    convertToViewportPoint: (x, y) => applyTransform(transform, x, y),
    convertToPdfPoint: (x, y) => applyInverseTransform(transform, x, y),
  };
}

/**
 * Client (mouse) coordinates → PDF user space for the page whose element
 * has bounding rect `pageRect`. The viewport must match the CSS size of
 * the page element (i.e. created with the displayed scale).
 */
export function clientToPdfPoint(
  viewport: ViewportLike,
  pageRect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
): Point {
  // If the element is scaled by CSS (e.g. during zoom transitions) map proportionally.
  const sx = pageRect.width ? viewport.width / pageRect.width : 1;
  const sy = pageRect.height ? viewport.height / pageRect.height : 1;
  const [x, y] = viewport.convertToPdfPoint((clientX - pageRect.left) * sx, (clientY - pageRect.top) * sy);
  return { x: x ?? 0, y: y ?? 0 };
}

/** PDF user-space point → CSS pixels relative to the page element. */
export function pdfPointToCss(viewport: ViewportLike, point: Point): Point {
  const [x, y] = viewport.convertToViewportPoint(point.x, point.y);
  return { x: x ?? 0, y: y ?? 0 };
}

/** SyncTeX box (bottom-left origin) → CSS rect, correct under any rotation. */
export function pdfBoxToCssRect(viewport: ViewportLike, box: Pick<PdfBox, 'x' | 'y' | 'width' | 'height'>): CssRect {
  const p1 = pdfPointToCss(viewport, { x: box.x, y: box.y });
  const p2 = pdfPointToCss(viewport, { x: box.x + box.width, y: box.y + box.height });
  const left = Math.min(p1.x, p2.x);
  const top = Math.min(p1.y, p2.y);
  return { left, top, width: Math.abs(p2.x - p1.x), height: Math.abs(p2.y - p1.y) };
}

/** Rounds to 3 decimals to keep requests stable and readable. */
export function roundPoint(point: Point): Point {
  return { x: Math.round(point.x * 1000) / 1000, y: Math.round(point.y * 1000) / 1000 };
}
