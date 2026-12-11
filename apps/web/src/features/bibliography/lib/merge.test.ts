import { describe, expect, it } from 'vitest';
import { ISSUE_KIND, filterRecords, mergeBibliography, sortRecords, type BibIssue, type BibRecord, type ServerIndex } from './merge';
import { parseBibtex } from './parser';

const span = (start: number, end: number) => ({ start, end });
const rec = (key: string, path: string, over: Partial<BibRecord> = {}): BibRecord => ({
  key,
  type: 'article',
  author: null,
  title: null,
  year: null,
  path,
  range: span(0, 10),
  keyRange: span(1, 5),
  live: false,
  ...over,
});

const server: ServerIndex = {
  entries: [rec('a', 'refs.bib', { author: 'Ann Smith', title: 'Graphs', year: '2001' }), rec('b', 'refs.bib'), rec('c', 'other.bib')],
  warnings: [
    { kind: ISSUE_KIND.MALFORMED, message: 'x', reason: 'expected-comma', path: 'refs.bib', range: span(1, 2), line: 3, key: null },
    { kind: ISSUE_KIND.DUPLICATE, message: 'dup', reason: null, path: 'other.bib', range: null, line: null, key: 'c' },
  ] satisfies BibIssue[],
  files: ['other.bib', 'refs.bib'],
};

describe('mergeBibliography', () => {
  it('returns the server data when no buffer is dirty', () => {
    const merged = mergeBibliography(server, new Map());
    expect(merged.records.map((r) => r.key)).toEqual(['a', 'b', 'c']);
    expect(merged.issues.map((i) => i.kind)).toEqual([ISSUE_KIND.MALFORMED]); // duplicates are recomputed
    expect(merged.files).toEqual(['other.bib', 'refs.bib']);
  });

  it('replaces everything the server knows about a dirty path with the live parse', () => {
    const live = parseBibtex('@book{a, title={Live}}\n@book{fresh, year=2024}\n@misc{broken\n');
    const merged = mergeBibliography(server, new Map([['refs.bib', live]]));
    const refs = merged.records.filter((r) => r.path === 'refs.bib');
    expect(refs.map((r) => [r.key, r.live])).toEqual([
      ['a', true],
      ['fresh', true],
    ]);
    expect(refs.find((r) => r.key === 'fresh')?.year).toBe('2024');
    expect(merged.records.find((r) => r.key === 'b')).toBeUndefined();
    // Server warnings for the path are dropped, live parse warnings take over.
    expect(merged.issues.filter((i) => i.path === 'refs.bib').map((i) => [i.kind, i.reason])).toEqual([[ISSUE_KIND.MALFORMED, 'unexpected-eof']]);
  });

  it('detects duplicates across the merged set, case-insensitively', () => {
    const live = parseBibtex('@misc{C, title={same key as other.bib}}');
    const merged = mergeBibliography(server, new Map([['refs.bib', live]]));
    const dups = merged.issues.filter((i) => i.kind === ISSUE_KIND.DUPLICATE);
    expect(dups).toHaveLength(1);
    expect(dups[0]).toMatchObject({ path: 'refs.bib', key: 'C', reason: 'other.bib' });
  });

  it('adds a buffer for a file the server did not index', () => {
    const merged = mergeBibliography(undefined, new Map([['new.bib', parseBibtex('@misc{z}')]]));
    expect(merged.records.map((r) => r.key)).toEqual(['z']);
    expect(merged.files).toEqual(['new.bib']);
  });
});

describe('filter and sort', () => {
  it('searches key, author, title and year with AND semantics', () => {
    const records = mergeBibliography(server, new Map()).records;
    expect(filterRecords(records, 'smith graphs').map((r) => r.key)).toEqual(['a']);
    expect(filterRecords(records, '2001').map((r) => r.key)).toEqual(['a']);
    expect(filterRecords(records, 'smith nothing')).toEqual([]);
    expect(filterRecords(records, '  ')).toHaveLength(3);
  });

  it('sorts by key without regard to case', () => {
    expect(sortRecords([rec('b', 'x'), rec('A', 'x')]).map((r) => r.key)).toEqual(['A', 'b']);
  });
});
