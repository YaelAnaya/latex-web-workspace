import { history, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, type Command } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { deleteLineOrSelection, editingKeymap, insertLineAbove, toggleWrap } from './editing-keymap';
import { LANGUAGE_IDS } from './languages';

// jsdom has no layout, and deleting a line measures where the cursor lands.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;

/** `|` marks the cursor, or both ends of the selection. */
function apply(command: Command, marked: string, readOnly = false) {
  const at = [...marked.matchAll(/\|/g)].map((m, i) => m.index - i);
  const view = new EditorView({
    state: EditorState.create({ doc: marked.replaceAll('|', ''), selection: EditorSelection.single(at[0]!, at[1] ?? at[0]!), extensions: [history(), EditorState.readOnly.of(readOnly)] }),
  });
  const handled = command(view);
  const { from, to } = view.state.selection.main;
  const text = view.state.doc.toString();
  const result = to > from ? `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}` : `${text.slice(0, from)}|${text.slice(from)}`;
  undo(view);
  const undone = view.state.doc.toString();
  view.destroy();
  return { handled, result, undone };
}

describe('editing keys', () => {
  it('⌘⌫ deletes the whole line from any column, as one undo step', () => {
    const { result, undone } = apply(deleteLineOrSelection, 'uno\ndos| dos\ntres');
    expect(result.replace('|', '')).toBe('uno\ntres');
    expect(undone).toBe('uno\ndos dos\ntres');
  });

  it('⌘⌫ with a selection deletes only the selection', () => {
    expect(apply(deleteLineOrSelection, 'uno |dos| tres').result).toBe('uno | tres');
  });

  it('opens a line above with the same indentation', () => {
    expect(apply(insertLineAbove, 'a\n  \\item b|').result).toBe('a\n  |\n  \\item b');
  });

  it('bold wraps the selection and pressing it again unwraps it', () => {
    const bold = toggleWrap('\\textbf{', '}');
    expect(apply(bold, 'un |texto| x').result).toBe('un \\textbf{|texto|} x');
    expect(apply(bold, 'un \\textbf{|texto|} x').result).toBe('un |texto| x');
    expect(apply(bold, 'a |b').result).toBe('a \\textbf{|}b');
  });

  it('unwraps from anywhere inside, and only the pair around the cursor', () => {
    const bold = toggleWrap('\\textbf{', '}');
    expect(apply(bold, '\\textbf{hola|}').result).toBe('hola|');
    expect(apply(bold, '\\textbf{a \\emph{b|} c}').result).toBe('a \\emph{b|} c');
    expect(apply(bold, '\\textbf{a} b| \\textbf{c}').result).toBe('\\textbf{a} b\\textbf{|} \\textbf{c}');
    const math = toggleWrap('$', '$');
    expect(apply(math, 'si $x|$ y').result).toBe('si x| y');
    expect(apply(math, '$a$ y| $b$').result).toBe('$a$ y$|$ $b$');
    expect(apply(math, 'cuesta 5\\$ |x|').result).toBe('cuesta 5\\$ $|x|$');
  });

  it('does nothing in a read-only document', () => {
    for (const command of [deleteLineOrSelection, insertLineAbove, toggleWrap('$', '$')]) expect(apply(command, 'a|b', true)).toMatchObject({ handled: false, result: 'a|b' });
  });

  it('LaTeX formatting keys exist only in LaTeX files', () => {
    const keys = (id: (typeof LANGUAGE_IDS)[keyof typeof LANGUAGE_IDS]) => editingKeymap(id).map((b) => b.key ?? b.mac);
    expect(keys(LANGUAGE_IDS.LATEX)).toContain('Mod-Shift-b');
    expect(keys(LANGUAGE_IDS.BIBTEX)).toEqual(['Cmd-Backspace', 'Alt-Enter', 'Shift-Alt-Enter']);
  });
});
