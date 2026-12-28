import { copyLineDown, deleteLine, insertBlankLine, moveLineDown, moveLineUp } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { Command, EditorView, KeyBinding } from '@codemirror/view';
import { LANGUAGE_IDS, type LanguageId } from './languages';

/** ⌘⌫: the whole line, or just the selected text when there is a selection. */
export const deleteLineOrSelection: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.every((r) => r.empty)) return deleteLine(view);
  view.dispatch(state.replaceSelection(''), { userEvent: 'delete.selection', scrollIntoView: true });
  return true;
};

/** A new line above the cursor's, with the same indentation. */
export const insertLineAbove: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  view.dispatch(
    state.changeByRange((range) => {
      const line = state.doc.lineAt(range.head);
      const indent = /^\s*/.exec(line.text)![0];
      return { changes: { from: line.from, insert: `${indent}\n` }, range: EditorSelection.cursor(line.from + indent.length) };
    }),
    { userEvent: 'input', scrollIntoView: true },
  );
  return true;
};

/** Offsets of `before` and `after` in `text` when they enclose `from…to`; the innermost pair wins. */
function enclosing(text: string, from: number, to: number, before: string, after: string): { open: number; close: number } | null {
  if (after === '}') {
    for (let open = text.lastIndexOf(before, from - before.length); open >= 0 && from >= before.length; open = open === 0 ? -1 : text.lastIndexOf(before, open - 1)) {
      let depth = 1;
      for (let i = open + before.length; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) {
          if (i >= to) return { open, close: i };
          break;
        }
      }
    }
    return null;
  }
  // Same delimiter on both sides ($…$): inside when an odd number of them comes before.
  const marks: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === after) marks.push(i);
  }
  const count = marks.filter((m) => m < from).length;
  const close = marks[count];
  return count % 2 === 1 && close !== undefined && close >= to ? { open: marks[count - 1]!, close } : null;
}

/** Wraps every selection in `before…after`; from anywhere inside an existing pair, removes it. */
export function toggleWrap(before: string, after: string): Command {
  return (view) => {
    const { state } = view;
    if (state.readOnly) return false;
    view.dispatch(
      state.changeByRange((r) => {
        const start = state.doc.lineAt(r.from).from;
        const pair = enclosing(state.sliceDoc(start, state.doc.lineAt(r.to).to), r.from - start, r.to - start, before, after);
        if (pair) {
          const open = start + pair.open;
          const close = start + pair.close;
          return {
            changes: [
              { from: open, to: open + before.length },
              { from: close, to: close + after.length },
            ],
            range: EditorSelection.range(r.from - before.length, r.to - before.length),
          };
        }
        return {
          changes: [
            { from: r.from, insert: before },
            { from: r.to, insert: after },
          ],
          range: EditorSelection.range(r.from + before.length, r.to + before.length),
        };
      }),
      { userEvent: 'input.format', scrollIntoView: true },
    );
    return true;
  };
}

/**
 * Editing keys on top of CodeMirror's defaults (which already move, copy and comment lines).
 * Must come before `defaultKeymap`, whose ⌘⌫ only deletes back to the start of the line.
 */
export function editingKeymap(languageId: LanguageId): KeyBinding[] {
  return [
    { mac: 'Cmd-Backspace', run: deleteLineOrSelection, preventDefault: true },
    { key: 'Alt-Enter', run: insertBlankLine, preventDefault: true },
    { key: 'Shift-Alt-Enter', run: insertLineAbove, preventDefault: true },
    ...(languageId === LANGUAGE_IDS.LATEX
      ? [
          { key: 'Mod-Shift-b', run: toggleWrap('\\textbf{', '}'), preventDefault: true },
          { key: 'Mod-Shift-i', run: toggleWrap('\\textit{', '}'), preventDefault: true },
          { key: 'Mod-Shift-m', run: toggleWrap('$', '$'), preventDefault: true },
        ]
      : []),
  ];
}

const focused = (command: Command) => (view: EditorView) => {
  command(view);
  view.focus();
};

/** The line commands, for menus. */
export const lineCommands = {
  delete: focused(deleteLine),
  duplicate: focused(copyLineDown),
  moveUp: focused(moveLineUp),
  moveDown: focused(moveLineDown),
  insertBelow: focused(insertBlankLine),
};
