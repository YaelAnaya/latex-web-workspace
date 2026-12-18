import { describe, expect, it } from 'vitest';
import { FILTER, buildItems } from './list';
import type { BibRecord } from './merge';

const record = (key: string): BibRecord => ({
  source: 'project',
  key,
  type: 'article',
  author: null,
  title: null,
  year: null,
  path: 'refs.bib',
  range: { start: 0, end: 1 },
  keyRange: { start: 0, end: 1 },
  live: false,
});
const RECORDS = ['a', 'b', 'c', 'd'].map(record);
const USES = new Map([
  ['b', 2],
  ['d', 1],
]);

const summary = (filter: (typeof FILTER)[keyof typeof FILTER]) =>
  buildItems(RECORDS, USES, filter).map((item) => (item.kind === 'header' ? `${item.group}:${item.count}` : `${item.ordinal}${item.record.key}${item.uses}`));

describe('buildItems', () => {
  it('puts the cited entries first under their own header, numbering across groups', () => {
    expect(summary(FILTER.ALL)).toEqual(['used:2', '1b2', '2d1', 'rest:2', '3a0', '4c0']);
  });

  it('applies the used / unused filters and drops empty groups', () => {
    expect(summary(FILTER.USED)).toEqual(['used:2', '1b2', '2d1']);
    expect(summary(FILTER.UNUSED)).toEqual(['rest:2', '1a0', '2c0']);
    expect(buildItems(RECORDS, new Map(), FILTER.USED)).toEqual([]);
    expect(buildItems(RECORDS, new Map(), FILTER.ALL)[0]).toEqual({ kind: 'header', group: 'rest', count: 4 });
  });
});
