import { redo, undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { runScopeHandlers, type EditorView } from '@codemirror/view';

/**
 * Editing commands shared by the editor toolbar and the context menu. Each one is a single
 * undoable transaction and returns focus to the editor.
 */
export const editCommands = {
  /** Wraps every selection range (or inserts an empty pair at the cursor). */
  wrap(view: EditorView, before: string, after = '}') {
    view.dispatch(
      view.state.changeByRange((r) => ({
        changes: [
          { from: r.from, insert: before },
          { from: r.to, insert: after },
        ],
        range: r.empty ? EditorSelection.cursor(r.from + before.length) : EditorSelection.range(r.from + before.length, r.to + before.length),
      })),
      { userEvent: 'input.format', scrollIntoView: true },
    );
    view.focus();
  },
  /** Replaces the main selection; the cursor lands `cursorOffset` chars into the text. */
  insert(view: EditorView, text: string, cursorOffset = text.length) {
    const r = view.state.selection.main;
    view.dispatch({ changes: { from: r.from, to: r.to, insert: text }, selection: EditorSelection.cursor(r.from + cursorOffset), userEvent: 'input', scrollIntoView: true });
    view.focus();
  },
  /** Inserts a block on its own line after the cursor line; the cursor goes to `cursorMarker` (removed) or the end. */
  block(view: EditorView, text: string, cursorMarker = '§') {
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    const at = text.indexOf(cursorMarker);
    const clean = at >= 0 ? text.replace(cursorMarker, '') : text;
    const insert = `\n${clean}`;
    view.dispatch({ changes: { from: line.to, insert }, selection: EditorSelection.cursor(line.to + 1 + (at >= 0 ? at : clean.length)), userEvent: 'input', scrollIntoView: true });
    view.focus();
  },
  /** Toggles `% ` on every line touched by the selection. */
  toggleComment(view: EditorView) {
    const { state } = view;
    const lines = new Set<number>();
    for (const r of state.selection.ranges) for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) lines.add(n);
    const all = [...lines].map((n) => state.doc.line(n));
    const commented = all.every((l) => /^\s*%/.test(l.text));
    view.dispatch({
      changes: all.map((l) => {
        if (!commented) return { from: l.from, insert: '% ' };
        const m = /^(\s*)% ?/.exec(l.text)!;
        return { from: l.from + m[1]!.length, to: l.from + m[0].length };
      }),
      userEvent: commented ? 'delete' : 'input',
    });
    view.focus();
  },
  undo(view: EditorView) {
    undo(view);
    view.focus();
  },
  redo(view: EditorView) {
    redo(view);
    view.focus();
  },
  /** Runs whatever the editor keymap binds to `key` (e.g. F12 → LSP definition). */
  runKey(view: EditorView, key: string, mods: { shiftKey?: boolean } = {}) {
    view.focus();
    runScopeHandlers(view, new KeyboardEvent('keydown', { key, ...mods }), 'editor');
  },
  selectedText(view: EditorView): string {
    const r = view.state.selection.main;
    return view.state.sliceDoc(r.from, r.to);
  },
};
