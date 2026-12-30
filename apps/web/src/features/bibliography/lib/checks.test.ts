import { describe, expect, it } from 'vitest';
import { checkReferences, type CheckedEntry } from './checks';

const entry = (key: string, over: Partial<CheckedEntry> = {}): CheckedEntry => ({ key, type: 'article', title: `A long enough title about ${key}`, author: 'Doe', year: '2024', doi: null, fields: new Set(['journal']), ...over });

describe('checkReferences', () => {
  it('finds nothing in a sound bibliography', () => {
    expect(checkReferences([entry('a'), entry('b')], ['A'], new Set(['a', 'b']))).toEqual([]);
  });

  it('tells keys that are cited and defined nowhere', () => {
    expect(checkReferences([], ['ghost', 'a'], new Set(['a']))).toEqual([{ kind: 'missing', key: 'ghost' }]);
  });

  it('finds the same work by DOI or title, but not by a short title', () => {
    const title = '{Deep} Residual Learning for Images';
    const found = checkReferences([entry('a', { doi: '10.1/X' }), entry('b', { doi: '10.1/x' }), entry('c', { title }), entry('d', { title: 'Deep residual learning for images' }), entry('e', { title: 'Preface' }), entry('f', { title: 'Preface' })], [], new Set());
    expect(found).toEqual([
      { kind: 'same-work', key: 'b', other: 'a', by: 'doi' },
      { kind: 'same-work', key: 'd', other: 'c', by: 'title' },
    ]);
  });

  it('names what an entry lacks, only as far as it can know', () => {
    const found = checkReferences([entry('a', { year: null, fields: new Set() }), entry('b', { fields: undefined }), entry('c', { type: 'misc', author: null })], [], new Set());
    expect(found).toEqual([{ kind: 'incomplete', key: 'a', fields: ['year', 'journal'] }]);
  });
});
