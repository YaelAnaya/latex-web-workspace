import { describe, expect, it } from 'vitest';
import { matchPdf } from './pdf-match';

const ref = (id: string, over: { citekey?: string; doi?: string | null; title?: string | null } = {}) => ({ id, citekey: id, doi: null, title: null, ...over });
const TITLE = 'An Empirical Study of {CNN} Compressions within Low-Power Devices';

describe('matchPdf', () => {
  it('identifies the article by a DOI on its first page', () => {
    const refs = [ref('a', { doi: '10.1109/icecs58634.2023.10382772' }), ref('b', { doi: '10.1109/other' })];
    expect(matchPdf('x.pdf', 'IEEE | DOI: 10.1109/ICECS58634.2023.10382772.\nAbstract', refs)).toEqual({ referenceId: 'a', by: 'doi' });
  });

  it('does not take a DOI for a longer one', () => {
    const refs = [ref('a', { doi: '10.1/ab' })];
    for (const text of ['10.1/abc', '10.1/ab.2', '10.1/ab-c']) expect(matchPdf('x.pdf', text, refs)).toBeNull();
    for (const text of ['10.1/ab', '(10.1/ab)', '10.1/ab. Next', '10.1/ab\n2']) expect(matchPdf('x.pdf', text, refs)?.by).toBe('doi');
  });

  it('identifies it by the citation key in the file name, also when downloaded twice', () => {
    const refs = [ref('a', { citekey: 'garbay2023empirical' })];
    expect(matchPdf('Garbay2023empirical (1).pdf', '', refs)).toEqual({ referenceId: 'a', by: 'key' });
  });

  it('only suggests by title: in the page, or in a file name cut short', () => {
    const refs = [ref('a', { title: TITLE })];
    const suggestion = { referenceId: 'a', by: 'title' };
    expect(matchPdf('10382772.pdf', 'An Empirical Study of CNN\nCompressions within Low-Power Devices\nAuthors', refs)).toEqual(suggestion);
    expect(matchPdf('An_Empirical_Study_of_CNN_Compressions.pdf', '', refs)).toEqual(suggestion);
  });

  it('gives no answer when the clue is ambiguous or too short', () => {
    expect(matchPdf('x.pdf', '10.1/a and 10.1/b', [ref('a', { doi: '10.1/a' }), ref('b', { doi: '10.1/b' })])).toBeNull();
    expect(matchPdf('x.pdf', TITLE, [ref('a', { title: TITLE }), ref('b', { title: TITLE })])).toBeNull();
    expect(matchPdf('x.pdf', 'About deep learning', [ref('a', { title: 'Deep learning' })])).toBeNull();
  });
});
