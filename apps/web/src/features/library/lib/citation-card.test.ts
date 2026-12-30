import { describe, expect, it } from 'vitest';
import { citationAt } from '@/features/bibliography/lib/cited';
import type { Annotation, Reference, ResearchFinding } from '@/lib/api-contract';
import { renderCitationCard } from './citation-card';

const labels = { openPdf: 'Open', notes: 'Notes', evidence: 'Evidence', page: (n: number) => `p${n}`, state: (f: ResearchFinding) => f.status, more: (n: number) => `+${n}` };
const reference = { id: 'r1', citekey: 'doe2024', title: '{A <b>title</b>}', author: 'Doe, Jane', year: '2024', file: null } as unknown as Reference;
const note = (over: Partial<Annotation>) => ({ id: 'a', page: 2, quote: '', comment: 'Look', ...over }) as Annotation;
const finding = (over: Partial<ResearchFinding>) => ({ id: 'f', referenceId: 'r1', kind: 'source', status: 'accepted', statement: '3 ms', locator: 'p. 4', ...over }) as ResearchFinding;

describe('citation card', () => {
  it('shows the article, its evidence and its notes as text', () => {
    const card = renderCitationCard({ reference, annotations: [note({}), note({ comment: '' })], findings: [finding({}), finding({ status: 'rejected', statement: 'no' }), finding({ referenceId: 'r2', statement: 'other' })] }, labels, 'en');
    expect(card.querySelector('b')).toBeNull();
    expect(card).toHaveTextContent('A <b>title</b>Jane Doe · 2024Evidence3 ms p. 4 · acceptedNotesLook p2Open');
    expect(card.querySelector('a')).toHaveAttribute('href', '/library/r1/read');
  });

  it('counts what does not fit, and has no link with nothing to open', () => {
    const many = [1, 2, 3, 4, 5].map((n) => finding({ statement: `s${n}` }));
    const card = renderCitationCard({ reference, annotations: [], findings: many }, labels, 'en');
    expect(card).toHaveTextContent('+2');
    expect(card.querySelector('a')).toBeNull();
  });
});

describe('citationAt', () => {
  const text = 'See \\citep[see][p.~3]{doe2024, abe2020} and \\textcite{x}. % \\cite{no}';
  const at = (needle: string) => citationAt(text, text.indexOf(needle) + 1);
  it('finds the key under the pointer in the whole cite family', () => {
    expect(at('doe2024')).toEqual({ key: 'doe2024', from: text.indexOf('doe2024'), to: text.indexOf('doe2024') + 7 });
    expect(at('abe2020')?.key).toBe('abe2020');
    expect(citationAt(text, text.indexOf('{x}') + 1)?.key).toBe('x');
  });
  it('is quiet elsewhere', () => {
    expect(at('citep')).toBeNull();
    expect(at('see]')).toBeNull();
    expect(at('no}')).toBeNull();
  });
});
