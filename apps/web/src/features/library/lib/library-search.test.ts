import { describe, expect, it } from 'vitest';
import { readPlace, validateLibrarySearch, writePlace } from './library-search';

const round = (search: Record<string, unknown>) => writePlace(readPlace(validateLibrarySearch(search)));

describe('the address of the library', () => {
  it('keeps the view and every filter', () => {
    const search = { view: 'favorites', q: 'edge', years: '2019-2024', tag: ['t1', 't2'], collection: ['c1'], reading: ['unread'] };
    expect(round(search)).toEqual(search);
    expect(round({ view: 'proposals', status: 'rejected', years: 'last-3' })).toEqual({ view: 'proposals', status: 'rejected', years: 'last-3' });
  });

  it('is empty for the plain library and ignores what it does not know', () => {
    expect(round({})).toEqual({});
    expect(round({ view: 'x', years: '20', tag: [1, null, ''], other: 'a', q: 2020 })).toEqual({ q: '2020', tag: ['1'] });
  });
});
