import { forEachDiagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Diagnostic } from '@/lib/api-contract';
import { EditorDiagnostics } from './editor-diagnostics';
import { EditorSession } from './editor-session';

const TEXT = ['\\documentclass{article}', '\\begin{document}', 'Como muestra \\citep{knuth}.', 'Ver \\ref{fig:x}.', '\\end{document}', ''].join('\n');
const at = (line: number, character = 0, end = character) => ({ start: { line: line - 1, character }, end: { line: line - 1, character: end } });

function linesOf(view: EditorView) {
  const out: Record<string, number> = {};
  forEachDiagnostic(view.state, (d, from) => {
    out[d.message] = view.state.doc.lineAt(from).number;
  });
  return out;
}

describe('EditorDiagnostics positions', () => {
  let host: HTMLDivElement;
  let session: EditorSession;
  let view: EditorView;
  let diagnostics: EditorDiagnostics;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    session = new EditorSession();
    view = new EditorView({ parent: host, dispatchTransactions: (trs) => trs.forEach((tr) => session.applyTransaction(tr)) });
    session.attachView(view);
    session.open({ path: 'main.tex', text: TEXT, diskHash: 'h' });
    diagnostics = new EditorDiagnostics(session);
  });

  afterEach(() => {
    diagnostics.dispose();
    session.detachView();
    view.destroy();
    host.remove();
  });

  const build: Diagnostic = { source: 'build', message: 'Undefined control sequence.', severity: 'error', path: 'main.tex', range: at(3), stale: false, tool: 'tex', raw: null };
  const lsp = (line: number): Diagnostic => ({ source: 'lsp', message: 'Undefined reference', severity: 'error', path: 'main.tex', range: at(line, 9, 14), stale: false });

  it('a build problem follows its text through edits when the LSP set changes afterwards', () => {
    diagnostics.set('build', 'main.tex', [build]);
    expect(linesOf(view)['Undefined control sequence.']).toBe(3);
    view.dispatch({ changes: { from: view.state.doc.line(2).from, insert: '\\usepackage{natbib}\n' } });
    // TexLab answers for the new version: its own positions are fresh, the build one stays mapped.
    diagnostics.set('lsp', 'main.tex', [lsp(5)]);
    expect(linesOf(view)).toEqual({ 'Undefined control sequence.': 4, 'Undefined reference': 5 });
    diagnostics.set('lsp', 'main.tex', []);
    expect(linesOf(view)).toEqual({ 'Undefined control sequence.': 4 });
  });

  it('a new build replaces the build set at its own positions; LSP ones keep theirs', () => {
    diagnostics.set('lsp', 'main.tex', [lsp(4)]);
    diagnostics.set('build', 'main.tex', [build]);
    view.dispatch({ changes: { from: 0, insert: '% nota\n' } });
    diagnostics.replaceAll('build', new Map([['main.tex', [{ ...build, range: at(4) }]]]));
    expect(linesOf(view)).toEqual({ 'Undefined control sequence.': 4, 'Undefined reference': 5 });
  });
});
