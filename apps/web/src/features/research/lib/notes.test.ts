import { describe, expect, it } from 'vitest';
import type { ResearchFinding } from '@/lib/api-contract';
import { notesOf, pages } from './notes';

const review = (sections: Record<string, string>) => ({ sections }) as unknown as ResearchFinding;

describe('notes of a review', () => {
  it('reads one note per line, with its page', () => {
    expect(notesOf(review({ problem: 'Actualizar sin reiniciar. (p. 1551, §1)\n\nSin página' }), 'problem').map((n) => [n.text, n.locator])).toEqual([
      ['Actualizar sin reiniciar.', 'p. 1551, §1'],
      ['Sin página', ''],
    ]);
    expect(notesOf(undefined, 'problem')).toEqual([]);
  });

  it('separates measure, value and conditions in the results only', () => {
    const line = 'Copia (memcpy): 0.08 a 0.44 ms. cápsulas de 6.00 KB (p. 1559, Tabla 1)';
    expect(notesOf(review({ results: line }), 'results')[0]!.measure).toEqual({ label: 'Copia (memcpy)', value: '0.08 a 0.44 ms', context: 'cápsulas de 6.00 KB' });
    expect(notesOf(review({ data: line }), 'data')[0]!.measure).toBeUndefined();
    expect(notesOf(review({ results: 'CVE corregidos: 12 de 12.' }), 'results')[0]!.measure).toEqual({ label: 'CVE corregidos', value: '12 de 12', context: '' });
    expect(notesOf(review({ results: 'Mejora sin cifras' }), 'results')[0]).toMatchObject({ text: 'Mejora sin cifras', locator: '' });
  });

  it('takes the pages of a locator', () => {
    expect(pages('p. 99:6, §3.1; p. 99:25, §8')).toEqual(['99:6', '99:25']);
    expect(pages('p. 10-12, §IV')).toEqual(['10-12']);
    expect(pages('§2')).toEqual([]);
  });
});
