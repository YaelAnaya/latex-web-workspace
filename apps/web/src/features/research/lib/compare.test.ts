import { describe, expect, it } from 'vitest';
import { compareLines, moveEdge, rankDimensions, relatedArticles, toParts } from './compare';
import type { MatrixRow } from './findings';

const row = (id: string, ...dimensions: string[]): MatrixRow => ({ referenceId: id, citekey: id, cells: new Map(dimensions.map((d) => [d, []])) });

describe('comparison of articles', () => {
  const rows = [row('a', 'Latency', 'Energy', 'Flash'), row('b', 'Privacy', 'Cost'), row('c', 'Energy'), row('d', 'Energy', 'Latency')];

  it('starts with the articles that have most in common', () => {
    expect(relatedArticles(rows, 3)).toEqual(['a', 'd', 'c']);
    expect(relatedArticles(rows.slice(0, 1))).toEqual(['a']);
    expect(relatedArticles([])).toEqual([]);
  });

  it('puts first what more of them speak about', () => {
    expect([...rankDimensions([rows[0]!, rows[2]!, rows[3]!], ['Cost', 'Flash', 'Latency', 'Energy'])]).toEqual([['Energy', 3], ['Latency', 2], ['Flash', 1]]);
  });

  it('keeps the lines and their order after a decision, and adds what arrives later', () => {
    const ranked = new Map([['Energy', 2], ['Latency', 1]]);
    expect(compareLines(ranked, new Map([['Cost', 1], ['Latency', 1]]))).toEqual([{ name: 'Energy', articles: 2 }, { name: 'Latency', articles: 1 }, { name: 'Cost', articles: 1 }]);
  });

  it('a column gives the next one what it loses, down to the minimum', () => {
    const parts = toParts([1, 1, 2]);
    expect(moveEdge(parts, 0, 0.4, 0.1)).toEqual([0.4, expect.closeTo(0.1), 0.5]);
    expect(moveEdge(parts, 0, 0.9, 0.1)).toEqual([0.4, expect.closeTo(0.1), 0.5]);
    expect(moveEdge(parts, 1, 0, 0.1)).toEqual([0.25, 0.1, expect.closeTo(0.65)]);
  });
});
