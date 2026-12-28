import { describe, expect, it } from 'vitest';
import type { ImportItem, ImportPreview, Reference } from '@/lib/api-contract';
import { draftBibtex, entryRow, importedReferences, isBibtex, matchPreview, shortAuthors, splitBibtex, type DraftRow } from './import-draft';

const item = (citekey: string, over: Partial<ImportItem> = {}): ImportItem => ({ citekey, entryType: 'article', title: null, status: 'new', existingId: null, reason: null, ...over });
const preview = (items: ImportItem[], warnings: ImportPreview['warnings'] = []): ImportPreview => ({ items, warnings });

describe('import draft', () => {
  it('tells BibTeX from links', () => {
    expect(isBibtex('@article{a, title={x}}')).toBe(true);
    expect(isBibtex('https://doi.org/10.1/x 10.2/y')).toBe(false);
  });

  it('splits BibTeX into one text per entry and names malformed entries by line', () => {
    const { entries, malformed } = splitBibtex('@article{a, title={A}}\n@book{b,\n  title={B},\n}\n@misc{broken, title = {x}\n');
    expect(entries).toEqual(['@article{a, title={A}}', '@book{b,\n  title={B},\n}']);
    expect(malformed).toHaveLength(1);
  });

  it('reads key, title, authors and year of an entry row', () => {
    const row = entryRow('r1', '@article{he2016deep, title={Deep Residual Learning}, author={He, Kaiming and Zhang, Xiangyu}, year={2016}}');
    expect(row).toMatchObject({ citekey: 'he2016deep', info: { title: 'Deep Residual Learning', year: '2016' } });
    expect(shortAuthors(row.info?.author)).toBe('He, Zhang');
    expect(shortAuthors('Ann Smith and Bob Jones and Carol Wu and Dan Li')).toBe('Smith, Jones, Wu et al.');
  });

  it('joins only the entry rows into the text the server previews and imports', () => {
    const rows: DraftRow[] = [entryRow('1', '@article{a, title={A}}\n'), { uid: '2', kind: 'pending', input: 'https://doi.org/10.1/x' }, entryRow('3', '  @book{b, title={B}}')];
    expect(draftBibtex(rows)).toBe('@article{a, title={A}}\n\n@book{b, title={B}}');
  });

  it('matches the n-th row with a key to the n-th preview item with that key, folded', () => {
    const rows = [entryRow('1', '@article{Smith2020, title={A}}'), entryRow('2', '@article{smith2020, title={A}}'), entryRow('3', '@article{big, title={B}}')];
    const result = matchPreview(rows, preview([item('smith2020'), item('SMITH2020', { status: 'conflict' })], [{ kind: 'invalid', message: 'x', line: null, key: 'big', reason: 'too-large' }]));
    expect(result.get('1')?.item?.status).toBe('new');
    expect(result.get('2')?.item?.status).toBe('conflict');
    expect(result.get('3')).toEqual({ item: undefined, warning: expect.objectContaining({ kind: 'invalid' }) });
  });

  it('lists what an import left in the library: new ones by key, the rest by id', () => {
    const known = [{ id: 'r7' } as Reference];
    const imported = importedReferences(
      preview([
        item('new1'),
        item('same', { status: 'identical', existingId: 'r1' }),
        item('kept', { status: 'conflict', existingId: 'r2', reason: 'citekey' }),
        item('swap', { status: 'conflict', existingId: 'r3', reason: 'citekey' }),
        item('bydoi', { status: 'conflict', existingId: 'r4', reason: 'doi' }),
      ]),
      { kept: 'skip', swap: 'replace', bydoi: 'skip' },
      known,
    );
    expect(imported).toEqual({ ids: ['r7', 'r1', 'r3', 'r4'], keys: ['new1'] });
  });
});
