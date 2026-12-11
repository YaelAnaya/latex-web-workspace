import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { forEachDiagnostic } from '@codemirror/lint';
import { history } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Diagnostic } from '@/lib/api-contract';
import { EditorDiagnostics } from './editor-diagnostics';
import { EditorSession, minimalChange } from './editor-session';
import { diffLines, withContext } from './line-diff';

describe('EditorSession — versions, listeners, read-only, replace/rebase, rename', () => {
  let session: EditorSession;
  let view: EditorView;
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    session = new EditorSession(() => [history()]);
    view = new EditorView({ parent: host, dispatchTransactions: (trs) => trs.forEach((tr) => session.applyTransaction(tr)) });
    session.attachView(view);
  });
  afterEach(() => {
    session.detachView();
    view.destroy();
    host.remove();
  });

  it('bumps a monotonic version on every change and notifies listeners', () => {
    const changed = vi.fn();
    const opened = vi.fn();
    session.addDocumentListener({ changed, opened });
    session.open({ path: 'a.tex', text: 'x', diskHash: 'h' });
    expect(opened).toHaveBeenCalledWith('a.tex');
    const v0 = session.getDocumentVersion('a.tex')!;
    view.dispatch({ changes: { from: 1, insert: 'y' } });
    const v1 = session.getDocumentVersion('a.tex')!;
    expect(v1.generation).toBe(v0.generation);
    expect(v1.version).toBeGreaterThan(v0.version);
    expect(changed).toHaveBeenCalledWith('a.tex', v1.version);
    // Selection-only transactions do not bump the version.
    view.dispatch({ selection: EditorSelection.cursor(0) });
    expect(session.getDocumentVersion('a.tex')).toEqual(v1);
  });

  it('restores a draft as a dirty, undoable edit and rebases on "keep mine"', () => {
    session.open({ path: 'a.tex', text: 'hello world', diskHash: 'h1' });
    session.replaceContent({ path: 'a.tex', text: 'hello draft world' }, { asBase: false });
    expect(view.state.doc.toString()).toBe('hello draft world');
    expect(session.isDirty('a.tex')).toBe(true);
    expect(session.getBaseHash('a.tex')).toBe('h1');
    expect(undo(view)).toBe(true);
    expect(session.isDirty('a.tex')).toBe(false);

    view.dispatch({ changes: { from: 0, insert: '>' } });
    session.rebase('a.tex', { text: 'disk now', diskHash: 'h2' });
    expect(session.getBaseHash('a.tex')).toBe('h2');
    expect(session.isDirty('a.tex')).toBe(true);
    expect(view.state.doc.toString()).toBe('>hello world');
  });

  it('applies read-only to every tab without touching text', () => {
    session.open({ path: 'a.tex', text: 'a', diskHash: 'h' });
    session.open({ path: 'b.tex', text: 'b', diskHash: 'h' });
    session.setReadOnly(true);
    expect(session.getSnapshot().readOnly).toBe(true);
    expect(view.state.readOnly).toBe(true);
    session.activate('a.tex');
    expect(view.state.readOnly).toBe(true);
    session.setReadOnly(false);
    expect(view.state.readOnly).toBe(false);
  });

  it('renames a tab keeping text, dirty state and undo history', () => {
    const renamed = vi.fn();
    session.addDocumentListener({ renamed });
    session.open({ path: 'old.tex', text: 'abc', diskHash: 'h' });
    view.dispatch({ changes: { from: 3, insert: 'd' } });
    expect(session.renamePath('old.tex', 'new/name.tex')).toBe(true);
    expect(session.getActivePath()).toBe('new/name.tex');
    expect(session.isDirty('new/name.tex')).toBe(true);
    expect(renamed).toHaveBeenCalledWith('old.tex', 'new/name.tex');
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('abc');
  });

  it('exposes cursor positions in UTF-16 and moves the selection of inactive tabs', () => {
    session.open({ path: 'a.tex', text: '😀x\nline', diskHash: 'h' });
    session.open({ path: 'b.tex', text: 'b', diskHash: 'h' });
    session.setSelection('a.tex', { line: 1, character: 2 });
    expect(session.getCursor('a.tex')).toEqual({ line: 1, character: 2 });
    session.activate('a.tex');
    expect(view.state.selection.main.head).toBe(4 + 2);
  });

  it('merges LSP and build diagnostics per tab', () => {
    session.open({ path: 'a.tex', text: 'one two', diskHash: 'h' });
    const diagnostics = new EditorDiagnostics(session);
    const d = (source: 'lsp' | 'build', character: number): Diagnostic => ({
      source,
      message: source,
      severity: 'warning',
      stale: false,
      range: { start: { line: 0, character }, end: { line: 0, character: character + 3 } },
    });
    diagnostics.set('lsp', 'a.tex', [d('lsp', 0)]);
    diagnostics.set('build', 'a.tex', [d('build', 4)]);
    const sources: string[] = [];
    forEachDiagnostic(view.state, (diag) => sources.push(diag.source ?? ''));
    expect(sources.sort()).toEqual(['build', 'lsp']);
    diagnostics.set('lsp', 'a.tex', []);
    sources.length = 0;
    forEachDiagnostic(view.state, (diag) => sources.push(diag.source ?? ''));
    expect(sources).toEqual(['build']);
    // Pending diagnostics apply when the tab opens.
    diagnostics.set('lsp', 'later.tex', [d('lsp', 0)]);
    session.open({ path: 'later.tex', text: 'abcdef', diskHash: 'h' });
    sources.length = 0;
    forEachDiagnostic(view.state, (diag) => sources.push(diag.source ?? ''));
    expect(sources).toEqual(['lsp']);
  });
});

describe('minimalChange / diffLines', () => {
  it('computes a single minimal replacement', () => {
    expect(minimalChange('abcdef', 'abXYef')).toEqual({ from: 2, to: 4, insert: 'XY' });
    expect(minimalChange('same', 'same')).toBeNull();
    expect(minimalChange('', 'new')).toEqual({ from: 0, to: 0, insert: 'new' });
  });

  it('diffs lines with context', () => {
    const lines = diffLines('a\nb\nc\nd', 'a\nB\nc\nd\ne');
    expect(lines.map((l) => `${l.op[0]}${l.text}`)).toEqual(['ea', 'db', 'aB', 'ec', 'ed', 'ae']);
    const many = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const changed = [...many];
    changed[10] = 'X';
    const compact = withContext(diffLines(many.join('\n'), changed.join('\n')), 2);
    expect(compact[0]).toEqual({ op: 'skip', count: 8 });
    expect(compact.at(-1)).toEqual({ op: 'skip', count: 7 });
  });
});
