import { describe, expect, it } from 'vitest';
import {
  applyInverseTransform,
  applyTransform,
  clientToPdfPoint,
  createViewport,
  pdfBoxToCssRect,
  pdfPointToCss,
  type ViewportParams,
} from './coordinates';

const LETTER: ViewportParams['viewBox'] = [0, 0, 612, 792];

function close(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
}

describe('viewport transform (mirrors pdf.js PageViewport)', () => {
  it('rotation 0, scale 1: bottom-left origin maps to the bottom of the canvas', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 1, rotation: 0 });
    expect(vp.transform).toEqual([1, 0, 0, -1, 0, 792]);
    expect([vp.width, vp.height]).toEqual([612, 792]);
    close(pdfPointToCss(vp, { x: 0, y: 0 }), { x: 0, y: 792 });
    close(pdfPointToCss(vp, { x: 0, y: 792 }), { x: 0, y: 0 });
    close(pdfPointToCss(vp, { x: 72, y: 720 }), { x: 72, y: 72 });
  });

  it.each([0.5, 1, 1.5, 2, 4])('scales linearly at %s×', (scale) => {
    const vp = createViewport({ viewBox: LETTER, scale, rotation: 0 });
    close(pdfPointToCss(vp, { x: 100, y: 700 }), { x: 100 * scale, y: (792 - 700) * scale });
  });

  it('rotation 90 swaps axes and dimensions', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 1, rotation: 90 });
    expect([vp.width, vp.height]).toEqual([792, 612]);
    close(pdfPointToCss(vp, { x: 0, y: 0 }), { x: 0, y: 0 }); // bottom-left → top-left
    close(pdfPointToCss(vp, { x: 612, y: 0 }), { x: 0, y: 612 });
    close(pdfPointToCss(vp, { x: 0, y: 792 }), { x: 792, y: 0 });
  });

  it('rotation 180 and 270 keep the page inside its viewport', () => {
    const v180 = createViewport({ viewBox: LETTER, scale: 1, rotation: 180 });
    close(pdfPointToCss(v180, { x: 0, y: 0 }), { x: 612, y: 0 });
    const v270 = createViewport({ viewBox: LETTER, scale: 1, rotation: 270 });
    expect([v270.width, v270.height]).toEqual([792, 612]);
    close(pdfPointToCss(v270, { x: 0, y: 0 }), { x: 792, y: 612 });
    expect(createViewport({ viewBox: LETTER, scale: 1, rotation: -90 }).transform).toEqual(v270.transform);
  });

  it('accounts for crop-box offsets (non-zero viewBox origin)', () => {
    const vp = createViewport({ viewBox: [50, 100, 562, 742], scale: 2, rotation: 0 });
    expect([vp.width, vp.height]).toEqual([1024, 1284]);
    close(pdfPointToCss(vp, { x: 50, y: 742 }), { x: 0, y: 0 }); // crop top-left
    close(pdfPointToCss(vp, { x: 562, y: 100 }), { x: 1024, y: 1284 }); // crop bottom-right
  });

  it('applies userUnit like pdf.js', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 1, rotation: 0, userUnit: 2 });
    expect(vp.width).toBe(1224);
  });

  it('round-trips points for every rotation, scale and crop offset', () => {
    for (const rotation of [0, 90, 180, 270]) {
      for (const scale of [0.5, 1, 1.25, 2, 4]) {
        const vp = createViewport({ viewBox: [18, 36, 630, 828], scale, rotation });
        for (const p of [{ x: 18, y: 36 }, { x: 300.5, y: 411.25 }, { x: 630, y: 828 }]) {
          const css = pdfPointToCss(vp, p);
          const [x, y] = vp.convertToPdfPoint(css.x, css.y);
          expect(x).toBeCloseTo(p.x, 6);
          expect(y).toBeCloseTo(p.y, 6);
        }
      }
    }
  });

  it('inverse transform is the inverse of the forward transform', () => {
    const m = [0, 1.5, 1.5, 0, -20, 33] as const;
    const [x, y] = applyTransform(m, 12, 34);
    expect(applyInverseTransform(m, x, y)).toEqual([expect.closeTo(12, 9), expect.closeTo(34, 9)]);
    expect(() => applyInverseTransform([0, 0, 0, 0, 0, 0], 1, 1)).toThrow();
  });
});

describe('client ⇄ PDF helpers used by SyncTeX', () => {
  it('converts a click relative to the page rect (CSS px, not DPR)', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 1.5, rotation: 0 });
    const rect = { left: 200, top: 1000, width: vp.width, height: vp.height };
    // 1 inch from the left, 1 inch from the top of the page
    const point = clientToPdfPoint(vp, rect, 200 + 72 * 1.5, 1000 + 72 * 1.5);
    close(point, { x: 72, y: 720 });
  });

  it('compensates when the element is CSS-scaled relative to the viewport', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 1, rotation: 0 });
    const rect = { left: 0, top: 0, width: 306, height: 396 }; // displayed at 50%
    close(clientToPdfPoint(vp, rect, 153, 198), { x: 306, y: 396 });
  });

  it('maps a SyncTeX box (bottom-left origin) to a CSS rect', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 2, rotation: 0 });
    const r = pdfBoxToCssRect(vp, { x: 72, y: 700, width: 100, height: 12 });
    expect(r.left).toBeCloseTo(144);
    expect(r.top).toBeCloseTo((792 - 712) * 2);
    expect(r.width).toBeCloseTo(200);
    expect(r.height).toBeCloseTo(24);
  });

  it('keeps box size correct under rotation (width/height swap at 90°)', () => {
    const vp = createViewport({ viewBox: LETTER, scale: 1, rotation: 90 });
    const r = pdfBoxToCssRect(vp, { x: 72, y: 700, width: 100, height: 12 });
    expect(r.width).toBeCloseTo(12);
    expect(r.height).toBeCloseTo(100);
    expect(r.left).toBeCloseTo(700);
    expect(r.top).toBeCloseTo(72);
  });
});
