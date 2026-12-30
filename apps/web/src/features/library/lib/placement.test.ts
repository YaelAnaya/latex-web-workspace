import { describe, expect, it } from 'vitest';
import type { ImportItem, Reference } from '@/lib/api-contract';
import { entryInfo, keysOf, normalizeDoi, placeEntry, withKey, type LibraryLookup } from './placement';

const NOW = '2026-12-12T10:00:00Z';
const HE = '@inproceedings{he2016deep,\n  title = {Deep Residual Learning for Image Recognition},\n  doi = {10.1109/cvpr.2016.90},\n  author = {He, Kaiming and Zhang, Xiangyu},\n  year = {2016},\n}\n';

const ref = (id: string, citekey: string, over: Partial<Reference> = {}): Reference => ({
  id,
  citekey,
  entryType: 'article',
  fields: [],
  doi: null,
  author: 'Someone',
  title: `Title of ${citekey}`,
  year: '2016',
  projectCount: 0,
  projects: [], collections: [], tags: [], favorite: false, readingState: 'unread',
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

/** A library that classifies like the server: the key first, then the DOI. */
function libraryOf(refs: Reference[], identical: string[] = []) {
  const asked: string[] = [];
  const lookup: LibraryLookup = {
    classify: async (bibtex) => {
      const info = entryInfo(bibtex)!;
      asked.push(info.citekey);
      const item = (status: ImportItem['status'], existingId: string | null, reason: ImportItem['reason']): ImportItem => ({ citekey: info.citekey, entryType: info.entryType, title: info.title, status, existingId, reason });
      const byKey = refs.find((r) => r.citekey.toLowerCase() === info.citekey.toLowerCase());
      if (byKey) return identical.includes(byKey.id) ? item('identical', byKey.id, null) : item('conflict', byKey.id, 'citekey');
      const byDoi = info.doi ? refs.find((r) => r.doi === info.doi) : undefined;
      return byDoi ? item('conflict', byDoi.id, 'doi') : item('new', null, null);
    },
    reference: async (id) => refs.find((r) => r.id === id)!,
  };
  return { lookup, asked };
}

describe('entry helpers', () => {
  it('reads the key, the type and the plain fields of one entry; anything else is not an entry', () => {
    expect(entryInfo(HE)).toEqual({ citekey: 'he2016deep', entryType: 'inproceedings', doi: '10.1109/cvpr.2016.90', author: 'He, Kaiming and Zhang, Xiangyu', title: 'Deep Residual Learning for Image Recognition', year: '2016' });
    expect(entryInfo(HE + HE)).toBeNull();
    expect(entryInfo('not bibtex')).toBeNull();
  });

  it('normalises a DOI like the server', () => {
    expect(normalizeDoi('https://doi.org/10.1109/CVPR.2016.90')).toBe('10.1109/cvpr.2016.90');
    expect(normalizeDoi('doi: 10.1/X')).toBe('10.1/x');
    expect(normalizeDoi('  ')).toBeNull();
    expect(normalizeDoi(null)).toBeNull();
  });

  it('renames an entry without touching the rest', () => {
    expect(withKey(HE, 'he2016deepb')).toBe(HE.replace('he2016deep,', 'he2016deepb,'));
  });

  it('lists the keys of a BibTeX text with their DOI', () => {
    expect([...keysOf(HE + '@book{Knuth1984, title={The TeXbook}}\n')]).toEqual([
      ['he2016deep', '10.1109/cvpr.2016.90'],
      ['knuth1984', null],
    ]);
    expect(keysOf('  ').size).toBe(0);
  });
});

describe('placeEntry', () => {
  it('a citation the library does not know is new under its own key', async () => {
    const { lookup } = libraryOf([ref('r1', 'smith2020')]);
    expect(await placeEntry(HE, lookup)).toEqual({ kind: 'new', bibtex: HE, citekey: 'he2016deep' });
  });

  it('never takes the key of another article: it gets the next free suffix', async () => {
    const { lookup, asked } = libraryOf([ref('r1', 'he2016deep', { title: 'Deep learning for crops', doi: '10.9999/other' }), ref('r2', 'He2016DeepB', { title: 'A third paper' })]);
    const placed = await placeEntry(HE, lookup);
    expect(placed).toEqual({ kind: 'new', bibtex: withKey(HE, 'he2016deepc'), citekey: 'he2016deepc' });
    expect(asked).toEqual(['he2016deep', 'he2016deepb', 'he2016deepc']);
  });

  it('recognises the article it already has: identical, by DOI under another key, by DOI under the same key', async () => {
    const same = ref('r1', 'he2016deep', { doi: '10.1109/cvpr.2016.90' });
    expect(await placeEntry(HE, libraryOf([same], ['r1']).lookup)).toEqual({ kind: 'existing', bibtex: HE, reference: same, match: 'identical' });
    expect(await placeEntry(HE, libraryOf([same]).lookup)).toEqual({ kind: 'existing', bibtex: HE, reference: same, match: 'doi' });
    const other = ref('r2', 'resnet', { doi: '10.1109/cvpr.2016.90' });
    expect(await placeEntry(HE, libraryOf([other]).lookup)).toEqual({ kind: 'existing', bibtex: HE, reference: other, match: 'doi' });
  });

  it('a reference without DOI that shares key and title is the same article, not a second one', async () => {
    const scholar = ref('r1', 'he2016deep', { title: 'Deep residual learning for image recognition' });
    expect(await placeEntry(HE, libraryOf([scholar]).lookup)).toEqual({ kind: 'existing', bibtex: HE, reference: scholar, match: 'title' });
  });

  it('finds the article under another key after stepping over a key that belongs to a different one', async () => {
    const other = ref('r1', 'he2016deep', { title: 'Deep learning for crops', doi: '10.9999/other' });
    const same = ref('r2', 'resnet', { doi: '10.1109/cvpr.2016.90' });
    const placed = await placeEntry(HE, libraryOf([other, same]).lookup);
    expect(placed).toMatchObject({ kind: 'existing', reference: same, match: 'doi' });
  });

  it('avoids the keys of the entries it travels with, and records its own', async () => {
    const { lookup, asked } = libraryOf([]);
    const taken = new Map<string, string | null>([['he2016deep', '10.9999/other']]);
    expect(await placeEntry(HE, lookup, taken)).toMatchObject({ kind: 'new', citekey: 'he2016deepb' });
    expect(asked).toEqual(['he2016deepb']);
    expect(taken.get('he2016deepb')).toBe('10.1109/cvpr.2016.90');
    // The same article again keeps its key: the import preview reports the repeat.
    expect(await placeEntry(withKey(HE, 'he2016deepb'), lookup, taken)).toMatchObject({ kind: 'new', citekey: 'he2016deepb' });
  });

  it('leaves text that is not one entry as it came', async () => {
    const { lookup, asked } = libraryOf([]);
    expect(await placeEntry('garbage', lookup)).toEqual({ kind: 'new', bibtex: 'garbage', citekey: '' });
    expect(asked).toEqual([]);
  });

  it('when every suffix is taken, keeps the key and lets the preview show the conflict', async () => {
    const refs = ['', ...'bcdefghijklmnopqrstuvwxyz'].map((s, i) => ref(`r${i}`, `he2016deep${s}`, { title: `Other ${i}`, doi: `10.9999/${i}` }));
    expect(await placeEntry(HE, libraryOf(refs).lookup)).toEqual({ kind: 'new', bibtex: HE, citekey: 'he2016deep' });
  });
});
