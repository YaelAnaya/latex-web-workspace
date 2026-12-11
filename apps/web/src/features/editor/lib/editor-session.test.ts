import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorSession } from './editor-session';
import { createEditorExtensions } from './extensions';
import { nullLspAdapter } from './lsp-adapter';
import { BOM } from './text-format';

const commands = { save: vi.fn(), saveAll: vi.fn(), build: vi.fn(), forwardSync: vi.fn(), insertEquation: vi.fn(), insertTable: vi.fn() };

function makeSession() {
  return new EditorSession((path, languageId) =>
    createEditorExtensions({
      path,
      languageId,
      label: path,
      commands,
      lsp: { adapter: () => nullLspAdapter, documentRef: () => null },
    }),
  );
}

describe('EditorSession', () => {
  let session: EditorSession;
  let view: EditorView;
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    session = makeSession();
    view = new EditorView({ parent: host, dispatchTransactions: (trs) => trs.forEach((tr) => session.applyTransaction(tr)) });
    session.attachView(view);
  });

  afterEach(() => {
    session.detachView();
    view.destroy();
    host.remove();
  });

  it('preserves selection, content and undo history per tab across switches', () => {
    session.open({ path: 'main.tex', text: '\\documentclass{article}\n\\begin{document}\n', diskHash: 'h1' });
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'Hola' } });
    view.dispatch({ selection: EditorSelection.cursor(3) });

    session.open({ path: 'refs.bib', text: '@article{knuth,\n  title={TAOCP}\n}\n', diskHash: 'h2' });
    expect(session.getActivePath()).toBe('refs.bib');
    expect(view.state.doc.toString()).toContain('@article');
    view.dispatch({ selection: EditorSelection.cursor(5) });

    session.activate('main.tex');
    expect(view.state.doc.toString()).toBe('\\documentclass{article}\n\\begin{document}\nHola');
    expect(view.state.selection.main.head).toBe(3);
    // Undo history belongs to the tab: undo removes "Hola" only in main.tex.
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('\\documentclass{article}\n\\begin{document}\n');

    session.activate('refs.bib');
    expect(view.state.selection.main.head).toBe(5);
    expect(view.state.doc.toString()).toContain('@article');
  });

  it('tracks dirty state against the base document and notifies only on change', () => {
    const listener = vi.fn();
    session.subscribe(listener);
    session.open({ path: 'a.tex', text: 'x', diskHash: 'base' });
    const calls = listener.mock.calls.length;

    view.dispatch({ changes: { from: 1, insert: 'y' } });
    expect(session.isDirty('a.tex')).toBe(true);
    expect(session.getSnapshot().tabs[0]?.dirty).toBe(true);
    view.dispatch({ changes: { from: 2, insert: 'z' } }); // still dirty: no new snapshot
    expect(listener.mock.calls.length).toBe(calls + 1);

    // Reverting the text clears the dirty flag (content equals the base).
    view.dispatch({ changes: { from: 1, to: 3 } });
    expect(session.isDirty('a.tex')).toBe(false);
  });

  it('builds save requests with original EOL/BOM and base hash, then marks saved', () => {
    session.open({ path: 'c.tex', text: `${BOM}a\r\nb\r\n`, diskHash: 'h0' });
    expect(view.state.doc.toString()).toBe('a\nb\n');
    view.dispatch({ changes: { from: 4, insert: 'c\n' } });
    const req = session.buildSaveRequest('c.tex')!;
    expect(req).toMatchObject({ text: `${BOM}a\r\nb\r\nc\r\n`, eol: 'CRLF', bom: true, baseHash: 'h0', requiresConfirmation: false });

    // Edit while the save is in flight: still dirty afterwards.
    view.dispatch({ changes: { from: 0, insert: '%' } });
    session.markSaved('c.tex', 'h1', req.doc);
    expect(session.isDirty('c.tex')).toBe(true);
    expect(session.buildSaveRequest('c.tex')?.baseHash).toBe('h1');
  });

  it('refuses to close dirty tabs unless forced, then activates a neighbour', () => {
    session.open({ path: 'a.tex', text: '', diskHash: 'a' });
    session.open({ path: 'b.tex', text: '', diskHash: 'b' });
    view.dispatch({ changes: { from: 0, insert: 'dirty' } });
    expect(session.close('b.tex')).toBe(false);
    expect(session.close('b.tex', true)).toBe(true);
    expect(session.getActivePath()).toBe('a.tex');
    expect(session.getSnapshot().tabs.map((t) => t.path)).toEqual(['a.tex']);
  });

  it('flags MIXED line endings for confirmation', () => {
    session.open({ path: 'm.tex', text: 'a\r\nb\nc\r\n', diskHash: 'm' });
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(session.buildSaveRequest('m.tex')?.requiresConfirmation).toBe(true);
  });

  it('reloads clean tabs after external changes but never dirty ones', () => {
    session.open({ path: 'a.tex', text: 'v1', diskHash: 'h1' });
    expect(session.reloadClean({ path: 'a.tex', text: 'v2', diskHash: 'h2' })).toBe(true);
    expect(view.state.doc.toString()).toBe('v2');
    expect(session.isDirty('a.tex')).toBe(false);
    view.dispatch({ changes: { from: 0, insert: '!' } });
    expect(session.reloadClean({ path: 'a.tex', text: 'v3', diskHash: 'h3' })).toBe(false);
    expect(view.state.doc.toString()).toBe('!v2');
  });
});
