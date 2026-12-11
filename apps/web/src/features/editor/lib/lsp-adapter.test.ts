import { CompletionContext } from '@codemirror/autocomplete';
import { forEachDiagnostic } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import type { DocVersion } from '@/lib/api-contract';
import { diagnosticsTransaction, lspCompletionSource, lspExtensions, nullLspAdapter, type LspAdapter } from './lsp-adapter';

const v1: DocVersion = { generation: 'g', version: 1 };

describe('LSP adapter seam', () => {
  it('maps pushed diagnostics (UTF-16 ranges) onto CodeMirror offsets', () => {
    let state = EditorState.create({ doc: '😀 \\foo\nline2', extensions: lspExtensions({ adapter: () => nullLspAdapter, documentRef: () => null }) });
    state = state.update(
      diagnosticsTransaction(state, [
        { source: 'build', severity: 'error', message: 'Undefined control sequence', stale: false, range: { start: { line: 0, character: 3 }, end: { line: 0, character: 7 } } },
        { source: 'lsp', severity: 'warning', message: 'no range', stale: true },
      ]),
    ).state;
    const found: { from: number; to: number; severity: string; source?: string | undefined }[] = [];
    forEachDiagnostic(state, (d, from, to) => found.push({ from, to, severity: d.severity, source: d.source }));
    expect(found).toContainEqual({ from: 3, to: 7, severity: 'error', source: 'build' });
    expect(found).toContainEqual({ from: 0, to: 7, severity: 'warning', source: 'lsp (stale)' });
  });

  it('drops completion responses computed for an older document version', async () => {
    let current = v1;
    const adapter: LspAdapter = {
      ...nullLspAdapter,
      complete: async () => {
        const response = { items: [{ label: '\\section' }], isIncomplete: false, version: v1 };
        current = { generation: 'g', version: 2 }; // user typed meanwhile
        return response;
      },
    };
    const source = lspCompletionSource({ adapter: () => adapter, documentRef: () => ({ path: 'a.tex', version: current }) });
    const state = EditorState.create({ doc: '\\sec' });
    const result = await source(new CompletionContext(state, 4, true));
    expect(result).toBeNull();
  });

  it('returns completions for the current version, starting at the command', async () => {
    const adapter: LspAdapter = {
      ...nullLspAdapter,
      complete: async (_doc, position) => {
        expect(position).toEqual({ line: 0, character: 4 });
        return { items: [{ label: '\\section', detail: 'sectioning' }], isIncomplete: false, version: v1 };
      },
    };
    const source = lspCompletionSource({ adapter: () => adapter, documentRef: () => ({ path: 'a.tex', version: v1 }) });
    const result = await source(new CompletionContext(EditorState.create({ doc: '\\sec' }), 4, true));
    expect(result?.from).toBe(0);
    expect(result?.options[0]).toMatchObject({ label: '\\section', detail: 'sectioning' });
  });
});
