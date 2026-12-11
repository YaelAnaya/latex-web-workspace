import { undo, undoDepth } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorSession } from '@/features/editor/lib/editor-session';
import { createEditorExtensions } from '@/features/editor/lib/extensions';
import { nullLspAdapter } from '@/features/editor/lib/lsp-adapter';
import { BUILDER_KIND } from './lib/builder-session';
import { useBuilders } from './use-builders';

const noop = () => undefined;
const commands = { save: noop, saveAll: noop, build: noop, forwardSync: noop, insertEquation: noop, insertTable: noop };

const MAIN = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nHola $x$ mundo\n\\end{document}\n';

describe('useBuilders (insertion transaction, cancel, version guard)', () => {
  let host: HTMLElement;
  let session: EditorSession;
  let view: EditorView;
  const dispatched = vi.fn();

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    dispatched.mockClear();
    session = new EditorSession((path, languageId) =>
      createEditorExtensions({ path, languageId, label: path, commands, lsp: { adapter: () => nullLspAdapter, documentRef: () => null } }),
    );
    view = new EditorView({
      parent: host,
      dispatchTransactions: (trs) => {
        dispatched(trs.length);
        trs.forEach((tr) => session.applyTransaction(tr));
      },
    });
    session.attachView(view);
    session.open({ path: 'main.tex', text: MAIN, diskHash: 'h1' });
  });

  afterEach(() => {
    session.detachView();
    view.destroy();
    host.remove();
  });

  const selectText = (needle: string) => {
    const from = view.state.doc.toString().indexOf(needle);
    view.dispatch({ selection: EditorSelection.single(from, from + needle.length) });
    dispatched.mockClear();
  };

  it('is disabled when the active document is not a .tex file, or there is none', () => {
    const { result } = renderHook(() => useBuilders(session));
    expect(result.current.canInsert).toBe(true);
    act(() => session.open({ path: 'refs.bib', text: '@article{a,}\n', diskHash: 'h2' }));
    expect(result.current.canInsert).toBe(false);
    act(() => result.current.open(BUILDER_KIND.TABLE));
    expect(result.current.request).toBeNull();
    act(() => void session.close('refs.bib'));
    act(() => void session.close('main.tex'));
    expect(result.current.canInsert).toBe(false);
  });

  it('cancel closes the dialog and never touches the document or the undo history', () => {
    const { result } = renderHook(() => useBuilders(session));
    act(() => result.current.open(BUILDER_KIND.TABLE));
    expect(result.current.request?.kind).toBe('table');
    act(() => result.current.cancel());
    expect(result.current.request).toBeNull();
    expect(dispatched).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe(MAIN);
    expect(undoDepth(view.state)).toBe(0);
    expect(session.isDirty('main.tex')).toBe(false);
  });

  it('inserts as one undo step, closes, and leaves the cursor after the inserted text', () => {
    const { result } = renderHook(() => useBuilders(session));
    const cursor = MAIN.indexOf('Hola');
    view.dispatch({ selection: EditorSelection.cursor(cursor) });
    dispatched.mockClear();
    act(() => result.current.open(BUILDER_KIND.EQUATION));
    let outcome: ReturnType<typeof result.current.insert> | undefined;
    act(() => {
      outcome = result.current.insert('\\(\\frac{a}{b}\\)', { block: false });
    });
    expect(outcome).toEqual({ ok: true });
    expect(result.current.request).toBeNull();
    expect(dispatched).toHaveBeenCalledTimes(1);
    expect(view.state.selection.main.head).toBe(cursor + '\\(\\frac{a}{b}\\)'.length);
    expect(undoDepth(view.state)).toBe(1);
    expect(session.isDirty('main.tex')).toBe(true);
    undo(view);
    expect(view.state.doc.toString()).toBe(MAIN);
  });

  it('pads block output with newlines when the cursor shares its line', () => {
    const { result } = renderHook(() => useBuilders(session));
    const cursor = MAIN.indexOf(' mundo');
    view.dispatch({ selection: EditorSelection.cursor(cursor) });
    act(() => result.current.open(BUILDER_KIND.TABLE));
    act(() => void result.current.insert('TABLE', { block: true }));
    expect(view.state.doc.toString()).toContain('Hola $x$\nTABLE\n mundo');
  });

  it('preloads a selected math expression and replaces exactly that range', () => {
    const { result } = renderHook(() => useBuilders(session));
    selectText('$x$');
    act(() => result.current.open(BUILDER_KIND.EQUATION));
    expect(result.current.request?.context.existing).toEqual({ mode: 'inline', latex: 'x', label: '' });
    expect(result.current.request?.context.preamble.packages.has('amsmath')).toBe(true);
    act(() => void result.current.insert('\\(y\\)', { block: false }));
    expect(view.state.doc.toString()).toContain('Hola \\(y\\) mundo');
    undo(view);
    expect(view.state.doc.toString()).toBe(MAIN);
  });

  it('inserts AFTER a selection that is not a math expression instead of overwriting it', () => {
    const { result } = renderHook(() => useBuilders(session));
    selectText('Hola');
    act(() => result.current.open(BUILDER_KIND.EQUATION));
    expect(result.current.request?.context.existing).toBeNull();
    act(() => void result.current.insert('\\(z\\)', { block: false }));
    expect(view.state.doc.toString()).toContain('Hola\\(z\\) $x$ mundo');
  });

  it('refuses to clobber when the range changed since the dialog opened, and can revalidate', () => {
    const { result } = renderHook(() => useBuilders(session));
    selectText('$x$');
    act(() => result.current.open(BUILDER_KIND.EQUATION));
    const from = MAIN.indexOf('$x$');
    // The document changes while the dialog is open (e.g. an external reload).
    act(() => view.dispatch({ changes: { from: from + 1, to: from + 2, insert: 'q' } }));
    dispatched.mockClear();
    const before = view.state.doc.toString();

    let outcome: ReturnType<typeof result.current.insert> | undefined;
    act(() => {
      outcome = result.current.insert('\\(y\\)', { block: false });
    });
    expect(outcome).toEqual({ ok: false, reason: 'stale' });
    expect(result.current.request).not.toBeNull(); // dialog stays open, draft kept
    expect(dispatched).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe(before);

    // Revalidate re-freezes the range from the current selection, then the insert succeeds.
    selectText('$q$');
    act(() => void result.current.revalidate());
    expect(result.current.request?.context.guard.expectedText).toBe('$q$');
    act(() => void result.current.insert('\\(y\\)', { block: false }));
    expect(view.state.doc.toString()).toContain('Hola \\(y\\) mundo');
  });

  it('refuses when the active tab changed while the dialog was open', () => {
    const { result } = renderHook(() => useBuilders(session));
    act(() => result.current.open(BUILDER_KIND.TABLE));
    act(() => session.open({ path: 'other.tex', text: 'otro', diskHash: 'h3' }));
    let outcome: ReturnType<typeof result.current.insert> | undefined;
    act(() => {
      outcome = result.current.insert('X', { block: false });
    });
    expect(outcome).toEqual({ ok: false, reason: 'stale' });
    expect(session.getState('other.tex')?.doc.toString()).toBe('otro');
    expect(session.getState('main.tex')?.doc.toString()).toBe(MAIN);
  });
});
