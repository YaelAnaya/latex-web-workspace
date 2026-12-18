import { describe, expect, it } from 'vitest';
import { citationPrefix } from './completion';
import { filterReferences, fold, referenceBibtex } from './reference';

const ref = (citekey: string, over: Record<string, unknown> = {}) => ({
  citekey,
  entryType: 'article',
  author: null as string | null,
  title: null as string | null,
  year: null as string | null,
  doi: null as string | null,
  ...over,
});

describe('referenceBibtex', () => {
  it('serializes like the server (raw values kept)', () => {
    expect(
      referenceBibtex({
        entryType: 'book',
        citekey: 'knuth1984',
        fields: [
          { name: 'author', value: '{Donald E. Knuth}' },
          { name: 'title', value: '{The {\\TeX}book}' },
          { name: 'month', value: 'jan # "~1"' },
        ],
      }),
    ).toBe('@book{knuth1984,\n  author = {Donald E. Knuth},\n  title = {The {\\TeX}book},\n  month = jan # "~1",\n}\n');
  });
});

describe('filterReferences', () => {
  const refs = [ref('perez2020', { author: 'Juan Pérez', title: 'Métodos', year: '2020' }), ref('knuth1984', { entryType: 'book', doi: '10.1000/xyz' })];

  it('ANDs terms over key, author, title, year, type and DOI, folding accents and case', () => {
    expect(filterReferences(refs, 'PEREZ metodos').map((r) => r.citekey)).toEqual(['perez2020']);
    expect(filterReferences(refs, 'book 10.1000').map((r) => r.citekey)).toEqual(['knuth1984']);
    expect(filterReferences(refs, '2020 book')).toEqual([]);
    expect(filterReferences(refs, ' ')).toHaveLength(2);
  });

  it('folds like the server', () => {
    expect(fold('Ñandú Éxito')).toBe('nandu exito');
  });
});

describe('citationPrefix', () => {
  it('finds the key being typed inside a citation command', () => {
    expect(citationPrefix('As shown \\cite{')).toBe('');
    expect(citationPrefix('\\citep{knu')).toBe('knu');
    expect(citationPrefix('\\citet[p.~2]{a,b, kn')).toBe('kn');
    expect(citationPrefix('\\parencite*[see][9]{doe')).toBe('doe');
    expect(citationPrefix('\\autocite{x}')).toBeNull(); // closed
    expect(citationPrefix('\\ref{fig')).toBeNull();
    expect(citationPrefix('text {knu')).toBeNull();
  });
});
