/**
 * Pliego brand generator. The mark is a folded sheet modelled as three surfaces (back sheet, curl,
 * front sheet), each with a shading function; an ordered 4×4 Bayer dither turns the shade into square
 * dots on a grid. Pure functions: the app renders `markPath` inline (PliegoMark) and
 * `scripts/generate-brand.ts` writes the static SVGs (favicon, logo, illustration) to `public/`.
 */

type Pt = readonly [number, number];

/** Object box in reference pixels (the source image is 736×725; the sheet sits at x 250–490, y 235–490). */
export const BOX = { x: 250, y: 235, w: 240, h: 255 } as const;

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function inside(p: Pt, poly: readonly Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Polygon with rounded corners (arc approximation) for the corners listed in `round`. */
function rounded(points: readonly Pt[], round: Record<number, number>): Pt[] {
  const out: Pt[] = [];
  points.forEach((p, i) => {
    const r = round[i];
    if (!r) return void out.push(p);
    const prev = points[(i - 1 + points.length) % points.length]!;
    const next = points[(i + 1) % points.length]!;
    const v1 = [prev[0] - p[0], prev[1] - p[1]];
    const v2 = [next[0] - p[0], next[1] - p[1]];
    const l1 = Math.hypot(v1[0]!, v1[1]!);
    const l2 = Math.hypot(v2[0]!, v2[1]!);
    const a: Pt = [p[0] + (v1[0]! / l1) * r, p[1] + (v1[1]! / l1) * r];
    const b: Pt = [p[0] + (v2[0]! / l2) * r, p[1] + (v2[1]! / l2) * r];
    // Quadratic curve a → p → b, sampled.
    for (let s = 0; s <= 6; s++) {
      const t = s / 6;
      out.push([(1 - t) ** 2 * a[0] + 2 * (1 - t) * t * p[0] + t * t * b[0], (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * p[1] + t * t * b[1]]);
    }
  });
  return out;
}

/* ---- geometry, in object-box coordinates (0..240 × 0..255) ---- */

/** Back sheet: tilted up to the right, partly hidden by the front sheet. */
const BACK: Pt[] = rounded(
  [
    [32, 30],
    [236, 4],
    [236, 132],
    [30, 100],
  ],
  { 0: 4 },
);
/** Front sheet: larger, rounded bottom corners; its right edge rolls back into the curl. */
const FRONT_TOP: [Pt, Pt] = [
  [5, 110],
  [190, 78],
];
const FRONT_BOTTOM: [Pt, Pt] = [
  [10, 252],
  [192, 224],
];
const FRONT: Pt[] = rounded([FRONT_TOP[0], FRONT_TOP[1], FRONT_BOTTOM[1], FRONT_BOTTOM[0]], { 2: 14, 3: 14 });

const edgeY = (edge: [Pt, Pt], x: number) => lerp(edge[0][1], edge[1][1], (x - edge[0][0]) / (edge[1][0] - edge[0][0]));

type Surface = { shade: (x: number, y: number) => number | null };

const back: Surface = {
  shade: (x, y) => {
    if (!inside([x, y], BACK)) return null;
    const top = lerp(30, 4, (x - 32) / 204);
    // Only the band above the front sheet shows: shade it against that edge, darkening into the
    // shadow the front sheet casts on it.
    const visibleBottom = x < 192 ? edgeY(FRONT_TOP, x) : lerp(100, 132, (x - 30) / 206);
    const t = clamp((y - top) / (visibleBottom - top));
    return clamp(0.36 + 0.5 * t ** 1.1 + 0.05 * (x / 240));
  },
};

/** The rolled edge behind the front sheet's top-right corner: dark fold, light inner lip, dark roll. */
const curl: Surface = {
  shade: (x, y) => {
    const cx = 212;
    const cy = 100;
    const dx = (x - cx) / 25;
    const dy = (y - cy) / 40;
    if (dx * dx + dy * dy > 1) return null;
    const lx = (x - 207) / 6;
    const ly = (y - 94) / 26;
    if (lx * lx + ly * ly <= 1) return 0.18 + 0.35 * clamp((y - 68) / 52);
    return clamp(0.86 + 0.14 * Math.abs(dx) + 0.06 * dy);
  },
};

const front: Surface = {
  shade: (x, y) => {
    if (!inside([x, y], FRONT)) return null;
    const top = edgeY(FRONT_TOP, x);
    const bottom = edgeY(FRONT_BOTTOM, x);
    const t = clamp((y - top) / (bottom - top));
    // A clean white lip along the top edge separates the two sheets.
    if (y - top < 5) return 0;
    // Grey body to solid black at the bottom; the right edge darkens where it turns into the roll.
    const fold = 0.38 * clamp((x - 168) / 22) * (1 - t * 0.5);
    return clamp(0.2 + 0.88 * t ** 0.95 + fold);
  },
};

/** Painter's order: back, curl, front. */
const SURFACES = [back, curl, front];

function shadeAt(x: number, y: number): number | null {
  let v: number | null = null;
  for (const s of SURFACES) {
    const shade = s.shade(x, y);
    if (shade !== null) v = shade;
  }
  return v;
}

/** Icon weight: coarser grid, more contrast and a faint silhouette, so the fold reads at 16–32 px. */
export const ICON_OPTIONS = { cell: 8, contrast: 1.3, silhouette: true } as const;

export interface MarkOptions {
  /** Grid pitch in object units: 4 ≈ the reference; larger = coarser (icon). */
  cell?: number;
  /** Extra contrast for small sizes. */
  contrast?: number;
  /** Faint filled silhouette under the dots, so the shape still reads at 16–32 px (icon only). */
  silhouette?: boolean;
}

const polyPath = (pts: readonly Pt[]) => `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
/** Silhouette of the three surfaces (the curl as an ellipse arc). */
export const SILHOUETTE = `${polyPath(BACK)}${polyPath(FRONT)}M187 100a25 40 0 1 0 50 0a25 40 0 1 0 -50 0Z`;

/** Dots of the dithered sheet, as SVG <path> data (one subpath per dot, square dots merge in the darks). */
export function markPath({ cell = 4, contrast = 1 }: MarkOptions = {}): string {
  const parts: string[] = [];
  for (let gy = 0; gy * cell < BOX.h; gy++) {
    for (let gx = 0; gx * cell < BOX.w; gx++) {
      const x = gx * cell + cell / 2;
      const y = gy * cell + cell / 2;
      const raw = shadeAt(x, y);
      if (raw === null) continue;
      const v = clamp(0.5 + (raw - 0.5) * contrast);
      const threshold = (BAYER[gy % 4]![gx % 4]! + 0.5) / 16;
      if (v <= threshold) continue;
      // Dots grow with the shade so the darkest band reads as solid, as in the reference.
      const s = cell * (0.66 + 0.34 * clamp((v - 0.82) / 0.14));
      const o = (cell - s) / 2;
      parts.push(`M${(gx * cell + o).toFixed(2)} ${(gy * cell + o).toFixed(2)}h${s.toFixed(2)}v${s.toFixed(2)}h${(-s).toFixed(2)}z`);
    }
  }
  return parts.join('');
}

const INK_STYLE = (standalone: boolean) =>
  `<style>.ink{fill:var(--pliego-ink,#0b0b0b)}.glyph{fill:var(--pliego-glyph,#adadad);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.paper{fill:var(--pliego-paper,#f3f3f2)}${
    standalone ? '@media (prefers-color-scheme:dark){.ink{fill:var(--pliego-ink,#f2f2f2)}.glyph{fill:var(--pliego-glyph,#3c3c3c)}.paper{fill:var(--pliego-paper,#111)}}' : ''
  }</style>`;

/** Logo / app icon: the dithered sheet on a transparent square, inverted in dark mode via CSS vars. */
export function markSvg(opts: MarkOptions & { standalone?: boolean; title?: string } = {}): string {
  const pad = 8;
  const size = Math.max(BOX.w, BOX.h) + pad * 2;
  const ox = (size - BOX.w) / 2;
  const oy = (size - BOX.h) / 2;
  const silhouette = opts.silhouette ? `<path class="ink" opacity="0.16" transform="translate(${ox} ${oy})" d="${SILHOUETTE}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${opts.title ?? 'Pliego'}">${INK_STYLE(!!opts.standalone)}${silhouette}<path class="ink" transform="translate(${ox} ${oy})" d="${markPath(opts)}"/></svg>`;
}

/* ---- illustration: the glyph halo ---- */

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Full illustration (736×725, like the reference): columns of grey monospace letters whose size and
 * density rise toward a halo around the sheet, then the dithered sheet on top.
 */
export function illustrationSvg({ standalone = false, seed = 7 }: { standalone?: boolean; seed?: number } = {}): string {
  const W = 736;
  const H = 725;
  const rand = mulberry32(seed);
  // Monospace grid: every cell holds a letter; size and weight follow a large elliptical halo.
  const cw = 9.5;
  const ch = 12.6;
  const cx = 368;
  const cy = 370;
  const glyphs: string[] = [];
  for (let row = 0; row * ch < H; row++) {
    for (let col = 0; col * cw < W; col++) {
      const x = col * cw + cw / 2;
      const y = row * ch + ch * 0.85;
      const d = Math.hypot((x - cx) / 360, (y - cy) / 345);
      const intensity = clamp(1.08 - d ** 1.6 + (rand() - 0.5) * 0.34);
      let glyph: string;
      let size: number;
      let tone: number;
      if (intensity > 0.6) {
        glyph = rand() < 0.82 ? 'g' : 'r';
        size = 14 + rand() * 2;
        tone = 0.72;
      } else if (intensity > 0.38) {
        glyph = 'grra'[Math.floor(rand() * 4)]!;
        size = 11 + rand() * 3;
        tone = 0.6;
      } else if (intensity > 0.2) {
        glyph = 'raam'[Math.floor(rand() * 4)]!;
        size = 8.5 + rand() * 2;
        tone = 0.5;
      } else {
        glyph = 'amr'[Math.floor(rand() * 3)]!;
        size = 6 + rand() * 1.5;
        tone = 0.4;
      }
      glyphs.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size.toFixed(1)}" opacity="${tone.toFixed(2)}" text-anchor="middle">${glyph}</text>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Pliego">${INK_STYLE(standalone)}<rect class="paper" width="${W}" height="${H}"/><g class="glyph">${glyphs.join('')}</g><path class="ink" transform="translate(${BOX.x} ${BOX.y})" d="${markPath({ cell: 4 })}"/></svg>`;
}
