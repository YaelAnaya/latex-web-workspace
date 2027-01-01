/** What the matrix compares: which articles it starts with, in what order it shows the dimensions and how the columns share the width. */
import { clamp } from '@/lib/clamp';
import type { MatrixRow } from './findings';

/** The articles side by side. */
export const MAX_ARTICLES = 4;

const shares = (a: MatrixRow, b: MatrixRow) => [...a.cells.keys()].filter((d) => b.cells.has(d)).length;

/** The articles with most dimensions in common: the ones there is something to compare in. */
export function relatedArticles(rows: readonly MatrixRow[], count = MAX_ARTICLES): string[] {
  const left = [...rows].sort((a, b) => b.cells.size - a.cells.size || a.citekey.localeCompare(b.citekey));
  const out = left.splice(0, 1);
  while (out.length < count && left.length > 0) {
    const score = (r: MatrixRow) => out.reduce((n, o) => n + shares(o, r), 0);
    const best = left.reduce((a, b) => (score(b) > score(a) ? b : a));
    out.push(...left.splice(left.indexOf(best), 1));
  }
  return out.map((r) => r.referenceId);
}

/** How many of the chosen articles speak about each dimension, the most shared first. */
export function rankDimensions(chosen: readonly MatrixRow[], dimensions: readonly string[]): Map<string, number> {
  const counted = dimensions.map((name) => [name, chosen.filter((r) => r.cells.has(name)).length] as const).filter(([, n]) => n > 0);
  return new Map(counted.sort((a, b) => b[1] - a[1]));
}

/**
 * The lines of the table. The order is the one it had when the articles were chosen: a decision must not
 * move or take away the line that is being read. What arrives later goes at the end.
 */
export function compareLines(ranked: ReadonlyMap<string, number>, live: ReadonlyMap<string, number>): { name: string; articles: number }[] {
  const names = [...ranked.keys(), ...[...live.keys()].filter((name) => !ranked.has(name))];
  return names.map((name) => ({ name, articles: Math.max(ranked.get(name) ?? 0, live.get(name) ?? 0) }));
}

/** Widths as parts of the whole, from 0 to 1. */
export function toParts(weights: readonly number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => w / total);
}

/** Moves the edge after a column: what one gains, the next one gives. */
export function moveEdge(parts: readonly number[], at: number, part: number, min: number): number[] {
  const both = parts[at]! + parts[at + 1]!;
  const next = clamp(part, Math.min(min, both / 2), Math.max(both - min, both / 2));
  return parts.map((p, i) => (i === at ? next : i === at + 1 ? both - next : p));
}
