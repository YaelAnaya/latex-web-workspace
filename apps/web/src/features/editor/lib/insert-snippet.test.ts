import { history, undo, undoDepth } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureRangeGuard, checkInsertion, insertSnippet, padBlock, rangeGuardHolds } from './insert-snippet';

describe('insert-snippet', () => {
  let host: HTMLElement;
  let view: EditorView;
  const dispatched = vi.fn();

  const make = (doc: string, selection?: EditorSelection) => {
    view = new EditorView({
      parent: host,
      state: EditorState.create({ doc, selection, extensions: [history()] }),
      dispatchTransactions: (trs, v) => {
        dispatched(trs.length);
        v.update(trs);
      },
    });
    return view;
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    dispatched.mockClear();
  });
  afterEach(() => {
    view.destroy();
    host.remove();
  });

  it('inserts in ONE transaction that a single undo reverts, and moves the cursor to the end of the text', () => {
    make('hello world');
    const text = '\\begin{table}\n  x\n\\end{table}';
    const result = insertSnippet(view, { from: 5, to: 5, text });
    expect(result).toEqual({ ok: true, cursor: 5 + text.length });
    expect(dispatched).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe(`hello${text} world`);
    expect(view.state.selection.main.head).toBe(5 + text.length);
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(view.state.doc.toString()).toBe('hello world');
  });

  it('replaces a selected range atomically and undoes it in one step', () => {
    make('a $x$ b');
    insertSnippet(view, { from: 2, to: 5, text: '\\(y\\)', expectedText: '$x$' });
    expect(view.state.doc.toString()).toBe('a \\(y\\) b');
    undo(view);
    expect(view.state.doc.toString()).toBe('a $x$ b');
  });

  it('focuses the editor after inserting', () => {
    make('abc');
    const focus = vi.spyOn(view, 'focus');
    insertSnippet(view, { from: 3, to: 3, text: 'd' });
    expect(focus).toHaveBeenCalled();
  });

  it('refuses a changed range without dispatching anything', () => {
    make('a $x$ b');
    const before = view.state.doc.toString();
    const result = insertSnippet(view, { from: 2, to: 5, text: 'NEW', expectedText: '$y$' });
    expect(result).toEqual({ ok: false, reason: 'stale' });
    expect(dispatched).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe(before);
    expect(undoDepth(view.state)).toBe(0);
  });

  it('refuses out-of-range insertions', () => {
    make('abc');
    expect(insertSnippet(view, { from: 2, to: 99, text: 'x' })).toEqual({ ok: false, reason: 'out-of-range' });
    expect(insertSnippet(view, { from: 3, to: 1, text: 'x' })).toEqual({ ok: false, reason: 'out-of-range' });
    expect(dispatched).not.toHaveBeenCalled();
  });

  describe('range guard (version guard)', () => {
    it('holds while the document is untouched', () => {
      make('one two three', EditorSelection.single(4, 7));
      const guard = captureRangeGuard(view.state, 4, 7);
      expect(guard.expectedText).toBe('two');
      expect(rangeGuardHolds(view.state, guard)).toBe(true);
    });

    it('detects a change inside the range', () => {
      make('one two three');
      const guard = captureRangeGuard(view.state, 4, 7);
      view.dispatch({ changes: { from: 5, to: 6, insert: 'X' } });
      expect(rangeGuardHolds(view.state, guard)).toBe(false);
    });

    it('detects an edit before an empty range (position shift) via the surrounding context', () => {
      make('one two three');
      const guard = captureRangeGuard(view.state, 7, 7);
      view.dispatch({ changes: { from: 0, insert: 'ZZ ' } });
      expect(rangeGuardHolds(view.state, guard)).toBe(false);
      expect(checkInsertion(view.state, { ...guard, text: '' })).toBe('stale');
    });

    it('detects text typed next to an empty range', () => {
      make('one two three');
      const guard = captureRangeGuard(view.state, 7, 7);
      view.dispatch({ changes: { from: 7, insert: '!' } });
      expect(rangeGuardHolds(view.state, guard)).toBe(false);
    });

    it('tolerates edits far from the frozen range', () => {
      make(`${'x'.repeat(100)} target ${'y'.repeat(100)}`);
      const guard = captureRangeGuard(view.state, 101, 107);
      view.dispatch({ changes: { from: 0, to: 1, insert: 'Z' } });
      expect(rangeGuardHolds(view.state, guard)).toBe(true);
    });
  });

  describe('padBlock', () => {
    it('adds newlines only when the range shares its line with other text', () => {
      make('before X after\n\nsolo line');
      expect(padBlock(view.state, 7, 7, 'T')).toBe('\nT\n');
      expect(padBlock(view.state, 0, 0, 'T')).toBe('T\n');
      expect(padBlock(view.state, 15, 15, 'T')).toBe('T');
      expect(padBlock(view.state, 16, 16, 'T')).toBe('T\n'); // start of a non-empty line
    });
  });
});
