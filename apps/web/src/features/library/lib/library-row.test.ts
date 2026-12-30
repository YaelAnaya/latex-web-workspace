import { describe, expect, it } from 'vitest';
import type { Reference } from '@/lib/api-contract';
import { collectionTree } from './organise';
import { listRows, NO_FILTERS, referenceRow, yearBounds, type LibraryQuery } from './library-row';

const ref = (citekey: string, year: string | null, over: Partial<Reference> = {}): Reference => ({
  id: citekey, citekey, entryType: 'article', fields: [{ name: 'booktitle', value: '{Proc. of X}' }], doi: null, author: 'Ann Smith and Bob Lee', title: citekey, year, file: null,
  projectCount: 0, projects: [], collections: [], tags: [], favorite: false, readingState: 'unread', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
});
const rows = [ref('a', '2019'), ref('b', '2024', { entryType: 'book' }), ref('c', null)].map((r) => referenceRow(r, (type) => (type === 'book' ? 'Libro' : type)));
const list = (over: Partial<LibraryQuery> = {}) => listRows(rows, { query: '', filters: NO_FILTERS, sort: { key: 'key', dir: 'asc' }, now: 2026, ...over });
const keys = (over: Partial<LibraryQuery>) => list(over).rows.map((r) => r.citekey);

describe('listRows', () => {
  it('searches every shown field, also the type as the page names it', () => {
    expect(keys({ query: 'libro' })).toEqual(['b']);
    expect(keys({ query: 'proc smith' })).toEqual(['a', 'b', 'c']);
  });

  it('filters by years, inclusive, and leaves out rows without one', () => {
    expect(yearBounds({ op: 'last', n: 3 }, 2026)).toEqual([2024, 2026]);
    expect(keys({ filters: { ...NO_FILTERS, years: { op: 'last', n: 3 } } })).toEqual(['b']);
    expect(keys({ filters: { ...NO_FILTERS, years: { op: 'between', from: 2019, to: 2024 } } })).toEqual(['a', 'b']);
  });

  it('counts each value given the search and the other filters, and offers only groups that separate rows', () => {
    const { options, years } = list({ filters: { ...NO_FILTERS, years: { op: 'between', from: 2024, to: 2024 } } });
    expect(options.type).toEqual([{ value: 'article', name: undefined, count: 0 }, { value: 'book', name: undefined, count: 1 }]);
    expect(options.project).toBeUndefined();
    expect(years).toEqual(new Map([[2019, 1], [2024, 1]]));
  });

  it('lists in a collection what its subcollections hold', () => {
    const tree = new Map(collectionTree([{ id: 'm', name: 'Models', referenceCount: 0 }, { id: 's', name: 'Small', parentId: 'm', referenceCount: 1 }]).map((c) => [c.id, c]));
    const filed = [ref('a', '2019', { collections: [{ id: 's', name: 'Small' }] }), ref('b', '2020')].map((r) => referenceRow(r, String, tree));
    const { rows: found, options } = listRows(filed, { query: '', filters: { ...NO_FILTERS, values: { ...NO_FILTERS.values, collection: new Set(['m']) } }, sort: { key: 'key', dir: 'asc' }, now: 2026 });
    expect(found.map((r) => r.citekey)).toEqual(['a']);
    expect(options.collection).toEqual([{ value: 'm', name: 'Models', count: 1 }, { value: 's', name: 'Models / Small', count: 1 }]);
  });

  it('sorts both ways', () => {
    expect(keys({ sort: { key: 'year', dir: 'desc' } })).toEqual(['b', 'a', 'c']);
  });
});
