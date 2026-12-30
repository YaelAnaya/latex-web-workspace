import { describe, expect, it } from 'vitest';
import type { ResearchFinding } from '@/lib/api-contract';
import { buildMatrix, matrixCsv, matrixMarkdown, validateResearchSearch } from './findings';

const finding = (over: Partial<ResearchFinding>): ResearchFinding => ({
  id: 'f1', projectId: 'p', kind: 'source', status: 'accepted', referenceId: 'r1', citekey: 'doe2024', statement: '3 ms', dimension: 'Latency', quote: 'q', locator: 'p. 4', sections: {}, counterSearch: '', evidenceIds: [], createdAt: '2026-01-01T00:00:00Z', ...over,
});

describe('comparison matrix', () => {
  const matrix = buildMatrix([
    finding({}),
    finding({ id: 'f2', dimension: 'latency', statement: '=1+1', referenceId: 'r2', citekey: 'abe2020' }),
    finding({ id: 'f3', dimension: 'Data', statement: 'a | "b"' }),
    finding({ id: 'f4', dimension: 'Energy', status: 'rejected' }),
    finding({ id: 'f5', kind: 'review', dimension: '' }),
    finding({ id: 'f6', kind: 'gap', dimension: '', referenceId: null }),
  ]);

  it('crosses articles and dimensions, without what was rejected', () => {
    expect(matrix.dimensions).toEqual(['Data', 'Latency']);
    expect(matrix.rows.map((r) => r.citekey)).toEqual(['abe2020', 'doe2024']);
    expect(matrix.rows[0]!.cells.get('Latency')!.map((f) => f.id)).toEqual(['f2']);
  });

  it('exports safe CSV and Markdown', () => {
    const text = (f: ResearchFinding) => f.statement;
    expect(matrixCsv(matrix, text, 'Reference')).toBe('\uFEFF"Reference","Data","Latency"\r\n"abe2020","","\'=1+1"\r\n"doe2024","a | ""b""","3 ms"\r\n');
    expect(matrixMarkdown(matrix, text, 'Reference')).toBe('| Reference | Data | Latency |\n| --- | --- | --- |\n| abe2020 |  | =1+1 |\n| doe2024 | a \\| "b" | 3 ms |\n');
  });
});

describe('research address', () => {
  it('keeps the views and what is open, also with the names of the first version', () => {
    expect(validateResearchSearch({ view: 'matrix', open: 'f1' })).toEqual({ view: 'matrix', open: 'f1' });
    expect(validateResearchSearch({ view: 'gaps', finding: 'f1' })).toEqual({ view: 'gaps', open: 'f1' });
    expect(validateResearchSearch({ view: 'reviews' })).toEqual({});
    expect(validateResearchSearch({ view: 'articles', open: 3 })).toEqual({});
  });
});
