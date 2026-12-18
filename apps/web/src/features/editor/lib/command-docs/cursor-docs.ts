import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { closeHoverTooltips, keymap, showTooltip, type EditorView, type Tooltip } from '@codemirror/view';
import { renderDocCard } from './doc-card';
import { commandAt } from './index';

/**
 * ⌘I / Ctrl+I: the documentation card for the command at the cursor (the
 * keyboard path to the hover card). Pressing it again expands the card;
 * Escape, typing or moving the cursor closes it. No animation: keyboard
 * actions repeat too often to wait for one.
 */
interface CursorDoc {
  pos: number;
  expanded: boolean;
}

const setCursorDoc = StateEffect.define<CursorDoc | null>();

const cursorDocField = StateField.define<CursorDoc | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setCursorDoc)) return effect.value;
    return tr.docChanged || tr.selection ? null : value;
  },
  provide: (field) =>
    showTooltip.compute([field], (state): Tooltip | null => {
      const value = state.field(field);
      const hit = value ? commandAt(state, value.pos) : null;
      if (!value || !hit) return null;
      return {
        pos: hit.from,
        above: true,
        create: (view) => {
          const dom = renderDocCard(hit.doc, { argIndex: hit.argIndex, expanded: value.expanded, view }, view.dom.ownerDocument);
          return { dom };
        },
      };
    }),
});

/** Opens the card for the command at the cursor; false when there is none. */
export function showCommandDocs(view: EditorView): boolean {
  const head = view.state.selection.main.head;
  if (!commandAt(view.state, head)) return false;
  view.dispatch({ effects: [setCursorDoc.of({ pos: head, expanded: false }), closeHoverTooltips] });
  return true;
}

export function cursorDocs(): Extension {
  return [
    cursorDocField,
    keymap.of([
      {
        key: 'Mod-i',
        preventDefault: true,
        run(view) {
          const head = view.state.selection.main.head;
          if (!commandAt(view.state, head)) return false;
          const open = view.state.field(cursorDocField);
          // One card at a time: the keyboard card replaces a hover card under the pointer.
          view.dispatch({ effects: [setCursorDoc.of(open ? (open.expanded ? null : { pos: head, expanded: true }) : { pos: head, expanded: false }), closeHoverTooltips] });
          return true;
        },
      },
      {
        key: 'Escape',
        run(view) {
          if (!view.state.field(cursorDocField)) return false;
          view.dispatch({ effects: setCursorDoc.of(null) });
          return true;
        },
      },
    ]),
  ];
}
