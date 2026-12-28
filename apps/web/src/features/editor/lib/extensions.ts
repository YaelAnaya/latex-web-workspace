import { closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionSource } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language';
import { lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { EditorState, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { diagnosticGutter } from './diagnostic-gutter';
import { editingKeymap } from './editing-keymap';
import { editorHighlighting, editorTheme } from './editor-theme';
import { LANGUAGE_IDS, languageExtension, type LanguageId } from './languages';
import { lspExtensions, type LspBindingOptions } from './lsp-adapter';
import { stickySection, stickySectionTheme } from './sticky-section';

export interface EditorCommands {
  save: () => void;
  saveAll: () => void;
  build: () => void;
  forwardSync: () => void;
  insertEquation: () => void;
  insertTable: () => void;
}

/**
 * Late-bound command handlers: editor states are created once per tab, but
 * the handlers (React callbacks) change every render. The registry is a
 * stable object whose handlers are swapped from a layout effect.
 */
export class CommandRegistry {
  private handlers: EditorCommands = { save() {}, saveAll() {}, build() {}, forwardSync() {}, insertEquation() {}, insertTable() {} };

  set(handlers: EditorCommands): void {
    this.handlers = handlers;
  }

  run(name: keyof EditorCommands): void {
    this.handlers[name]();
  }
}

export interface EditorExtensionOptions {
  path: string;
  languageId: LanguageId;
  commands: EditorCommands;
  lsp: Omit<LspBindingOptions, 'documentRef'> & { documentRef: LspBindingOptions['documentRef'] };
  /** Accessible name for the editing surface. */
  label: string;
  /** Location history (Alt+Left/Right; Ctrl+- / Ctrl+Shift+- on macOS, where Alt+Arrow moves by word). */
  navigation?: { back: () => void; forward: () => void };
  /** Completion sources next to the LSP's (e.g. library references inside `\cite{}`). */
  completions?: readonly CompletionSource[];
}

const runAndHandle = (fn: () => void) => () => {
  fn();
  return true;
};

/**
 * Per-tab editor extensions: line numbers, search/replace, bracket
 * matching, basic indentation, history (undo per tab) and LSP seams.
 * App-level shortcuts (UX brief §5) are bound here with `preventDefault`
 * so the browser's own Save/Find dialogs do not open.
 */
export function createEditorExtensions(options: EditorExtensionOptions): Extension {
  const { commands } = options;
  return [
    lineNumbers(),
    // Problem icons right after the line numbers + the problem card's state (F8 / ⇧F8, ⌘.).
    diagnosticGutter(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    indentUnit.of('  '),
    EditorState.tabSize.of(2),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.lineWrapping,
    // tabindex=0 lets axe see focusable content inside the scrollable .cm-scroller (scrollable-region-focusable).
    EditorView.contentAttributes.of({ 'aria-label': options.label, tabindex: '0', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
    languageExtension(options.languageId),
    ...(options.languageId === LANGUAGE_IDS.LATEX ? [stickySection, stickySectionTheme] : []),
    editorHighlighting,
    editorTheme,
    lspExtensions(options.lsp, options.completions),
    ...(options.navigation
      ? [
          keymap.of([
            { key: 'Alt-ArrowLeft', mac: 'Ctrl--', run: runAndHandle(options.navigation.back), preventDefault: true },
            { key: 'Alt-ArrowRight', mac: 'Ctrl-Shift--', run: runAndHandle(options.navigation.forward), preventDefault: true },
          ]),
        ]
      : []),
    keymap.of([
      { key: 'Mod-s', run: runAndHandle(commands.save), preventDefault: true },
      { key: 'Mod-Shift-s', run: runAndHandle(commands.saveAll), preventDefault: true },
      { key: 'Mod-Enter', run: runAndHandle(commands.build), preventDefault: true },
      { key: 'Mod-Shift-Enter', run: runAndHandle(commands.forwardSync), preventDefault: true },
      // Visual builders (FR-13/15). The brief lists no binding, so these are proposals with menu equivalents.
      { key: 'Mod-Alt-m', run: runAndHandle(commands.insertEquation), preventDefault: true },
      { key: 'Mod-Alt-t', run: runAndHandle(commands.insertTable), preventDefault: true },
      // Find/replace share CodeMirror's panel; Mod-h is an alias (Cmd-H hides apps on macOS,
      // so Mod-Alt-f from searchKeymap remains the validated alternative there).
      { key: 'Mod-h', run: openSearchPanel, preventDefault: true },
      ...editingKeymap(options.languageId),
      ...closeBracketsKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...lintKeymap,
      indentWithTab,
      ...defaultKeymap,
    ]),
  ];
}
