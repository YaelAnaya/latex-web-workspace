import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Diagnostic } from '@/lib/api-contract';
import { EditorSessionContext } from '../editor-context';
import { cardLine, openCard } from '../lib/diagnostic-gutter';
import { EditorDiagnostics } from '../lib/editor-diagnostics';
import { EditorSession } from '../lib/editor-session';
import { createEditorExtensions } from '../lib/extensions';
import { nullLspAdapter } from '../lib/lsp-adapter';
import { DiagnosticCard } from './DiagnosticCard';

const MAIN = ['\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}', 'Como muestra \\citep{knuth}.', 'donde x_i varía', '\\end{document}', ''].join('\n');
const commands = { save() {}, saveAll() {}, build() {}, forwardSync() {}, insertEquation() {}, insertTable() {} };

const at = (line: number) => ({ start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } });

describe('DiagnosticCard', () => {
  let host: HTMLDivElement;
  let session: EditorSession;
  let view: EditorView;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    session = new EditorSession((path, languageId) =>
      createEditorExtensions({ path, languageId, label: path, commands, lsp: { adapter: () => nullLspAdapter, documentRef: () => null } }),
    );
    view = new EditorView({ parent: host, dispatchTransactions: (trs) => trs.forEach((tr) => session.applyTransaction(tr)) });
    session.attachView(view);
    session.open({ path: 'main.tex', text: MAIN, diskHash: 'h1' });
    const build: Diagnostic[] = [
      { source: 'build', message: 'Undefined control sequence.', severity: 'error', path: 'main.tex', range: at(4), stale: false, tool: 'tex', raw: 'l.4 Como muestra \\citep' },
      { source: 'build', message: 'Something unusual happened', severity: 'warning', path: 'main.tex', range: at(4), stale: true, tool: 'tex', raw: null },
      { source: 'build', message: 'Missing $ inserted.', severity: 'error', path: 'main.tex', range: at(5), stale: false, tool: 'tex', raw: 'l.5 donde x_' },
    ];
    new EditorDiagnostics(session).replaceAll('build', new Map([['main.tex', build]]));
  });

  afterEach(() => {
    session.detachView();
    view.destroy();
    host.remove();
  });

  const renderCard = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorSessionContext value={session}>
          <DiagnosticCard projectId="p1" rootTex="main.tex" />
        </EditorSessionContext>
      </QueryClientProvider>,
    );

  it('shows the catalogue reading, source, log and a pager for a line with several problems', () => {
    renderCard();
    act(() => openCard(view, 4, { pinned: true }));
    const card = screen.getByRole('dialog', { name: 'Problemas de la línea 4' });
    expect(card).toHaveTextContent('Comando no definido: \\citep');
    expect(card).toHaveTextContent('\\citep lo define el paquete natbib');
    expect(card).toHaveTextContent('main.tex:4 · TeX');
    expect(card).toHaveTextContent('1 de 2');
    fireEvent.click(screen.getByRole('button', { name: 'Registro de TeX' }));
    expect(card).toHaveTextContent('l.4 Como muestra \\citep');
    // Second problem: unknown message → its own text, no invented explanation; stale badge.
    fireEvent.click(screen.getByRole('button', { name: 'Problema siguiente de esta línea' }));
    expect(card).toHaveTextContent('Something unusual happened');
    expect(card).toHaveTextContent('Obsoleto');
    expect(screen.queryByRole('button', { name: /Cargar el paquete/ })).toBeNull();
  });

  it('loads the package in the root preamble as one undoable edit, and the icon goes away', () => {
    renderCard();
    act(() => openCard(view, 4, { pinned: true }));
    act(() => fireEvent.click(screen.getByRole('button', { name: /Cargar el paquete natbib/ })));
    expect(view.state.doc.line(3).text).toBe('\\usepackage{natbib}');
    // The build problem is now in an edited buffer: marked stale, like in the Problems panel.
    expect(screen.getByRole('dialog')).toHaveTextContent('Obsoleto');
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe(MAIN);
  });

  it('wraps the lone math token and closes with Escape', () => {
    renderCard();
    act(() => openCard(view, 5, { pinned: true }));
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Escribir x_i entre $…$' })));
    expect(view.state.doc.line(5).text).toBe('donde $x_i$ varía');
    act(() => openCard(view, 4, { pinned: true }));
    act(() => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }));
    expect(cardLine(view.state)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes a pinned card on a click outside', () => {
    renderCard();
    act(() => openCard(view, 4, { pinned: true }));
    act(() => fireEvent.pointerDown(document.body));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
