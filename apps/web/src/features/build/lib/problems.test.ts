import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '@/lib/api-contract';
import { countProblems, DEFAULT_FILTER, filterProblems, mergeProblems, SOURCE_FILTERS, type DiagnosticInput } from './problems';

const at = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 0 } });

const buildDiags: DiagnosticInput[] = [
  { source: 'build', severity: 'warning', message: 'Overfull \\hbox', path: 'chapters/intro.tex', range: at(9), stale: false, tool: 'tex' },
  { source: 'build', severity: 'error', message: 'Undefined control sequence', path: 'main.tex', range: at(4), stale: false, tool: 'tex' },
  { source: 'build', severity: 'error', message: 'Emergency stop', path: null, range: null, stale: false, tool: 'latexmk' },
  { source: 'build', severity: 'info', message: 'Rerun', path: 'chapters/intro.tex', range: at(1), stale: true },
];

const lspMap = new Map<string, Diagnostic[]>([
  ['main.tex', [{ source: 'lsp', severity: 'warning', message: 'Unused label', path: 'main.tex', range: at(2), stale: false }]],
  ['refs.bib', [{ source: 'lsp', severity: 'error', message: 'Missing comma', path: 'refs.bib', range: at(0), stale: true }]],
]);

describe('mergeProblems', () => {
  const problems = mergeProblems({ build: buildDiags, lsp: lspMap.values() });

  it('merges both sources, errors first, then by path and line', () => {
    expect(problems.map((p) => `${p.severity}:${p.source}:${p.path ?? '-'}`)).toEqual([
      'error:build:main.tex',
      'error:lsp:refs.bib',
      'error:build:-',
      'warning:build:chapters/intro.tex',
      'warning:lsp:main.tex',
      'info:build:chapters/intro.tex',
    ]);
  });

  it('keeps errors without a location in the list', () => {
    const stop = problems.find((p) => p.message === 'Emergency stop');
    expect(stop).toMatchObject({ path: null, range: null, tool: 'latexmk' });
  });

  it('marks stale from the server flag and from unsaved buffers (build only)', () => {
    const merged = mergeProblems({ build: buildDiags, lsp: lspMap.values(), dirtyPaths: new Set(['main.tex']) });
    const byMessage = Object.fromEntries(merged.map((p) => [p.message, p]));
    expect(byMessage['Undefined control sequence']).toMatchObject({ stale: true, staleReason: 'dirty' });
    expect(byMessage['Rerun']).toMatchObject({ stale: true, staleReason: 'changed' });
    // LSP diagnostics follow their own version tracking: a dirty buffer does not make them stale.
    expect(byMessage['Unused label']).toMatchObject({ stale: false });
    expect(byMessage['Missing comma']).toMatchObject({ stale: true });
  });

  it('a new build replaces build diagnostics only; LSP ones stay', () => {
    const before = mergeProblems({ build: buildDiags, lsp: lspMap.values() });
    const after = mergeProblems({ build: [], lsp: lspMap.values() });
    expect(before.filter((p) => p.source === 'build')).toHaveLength(4);
    expect(after.filter((p) => p.source === 'build')).toHaveLength(0);
    expect(after.filter((p) => p.source === 'lsp')).toHaveLength(2);
  });

  it('gives every problem a unique id', () => {
    expect(new Set(problems.map((p) => p.id)).size).toBe(problems.length);
  });
});

describe('filterProblems', () => {
  const problems = mergeProblems({ build: buildDiags, lsp: lspMap.values() });

  it('filters by source', () => {
    expect(filterProblems(problems, { ...DEFAULT_FILTER, source: SOURCE_FILTERS.LSP }, null).every((p) => p.source === 'lsp')).toBe(true);
    expect(filterProblems(problems, { ...DEFAULT_FILTER, source: SOURCE_FILTERS.BUILD }, null)).toHaveLength(4);
  });

  it('filters by severity', () => {
    const errors = filterProblems(problems, { ...DEFAULT_FILTER, severities: new Set(['error']) }, null);
    expect(errors.map((p) => p.severity)).toEqual(['error', 'error', 'error']);
  });

  it('current file only: matching path, location-less problems excluded', () => {
    const current = filterProblems(problems, { ...DEFAULT_FILTER, currentFileOnly: true }, 'main.tex');
    expect(current.map((p) => p.message)).toEqual(['Undefined control sequence', 'Unused label']);
    expect(filterProblems(problems, { ...DEFAULT_FILTER, currentFileOnly: true }, null)).toEqual([]);
  });

  it('counts by severity (hint/info together)', () => {
    expect(countProblems(problems)).toEqual({ error: 3, warning: 2, info: 1, total: 6 });
  });
});
