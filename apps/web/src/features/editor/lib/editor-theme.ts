import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/**
 * Editor chrome + syntax colours, all from CSS custom properties defined in
 * src/index.css, so light/dark switch without reconfiguring CodeMirror.
 */
export const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--editor-font-size, 14px)',
    backgroundColor: 'var(--background)',
    color: 'var(--foreground)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.6',
  },
  '.cm-content': { caretColor: 'var(--foreground)', paddingBlock: '8px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)', borderLeftWidth: '2px' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--editor-selection) !important',
  },
  '.cm-activeLine': { backgroundColor: 'var(--editor-active-line)' },
  '.cm-gutters': {
    backgroundColor: 'var(--background)',
    color: 'var(--muted-foreground)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLineGutter': { backgroundColor: 'var(--editor-active-line)', color: 'var(--foreground)' },
  '.cm-lineNumbers .cm-gutterElement': { paddingInline: '8px 6px', minWidth: '3ch' },
  '.cm-matchingBracket': {
    backgroundColor: 'transparent',
    outline: '1px solid var(--primary)',
    borderRadius: '2px',
  },
  '.cm-nonmatchingBracket': { outline: '1px solid var(--error)', backgroundColor: 'transparent' },
  '.cm-searchMatch': { backgroundColor: 'var(--editor-search-match)', outline: '1px solid var(--warning)' },
  '.cm-searchMatch.cm-searchMatch-selected': { outline: '2px solid var(--primary)' },
  '.cm-panels': { backgroundColor: 'var(--surface)', color: 'var(--foreground)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panel.cm-search': { padding: '6px 8px', fontFamily: 'var(--font-sans)', fontSize: '12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '12px' },
  '.cm-textfield': {
    border: '1px solid var(--input)',
    borderRadius: '4px',
    backgroundColor: 'var(--background)',
    color: 'var(--foreground)',
    padding: '2px 6px',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--muted)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    color: 'var(--foreground)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
    borderRadius: '6px',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--primary)',
    color: 'var(--primary-foreground)',
  },
  '.cm-tooltip.cm-tooltip-hover': { padding: '6px 8px', maxWidth: '480px', fontFamily: 'var(--font-sans)' },
  '.cm-lsp-hover': { whiteSpace: 'pre-wrap', margin: 0, fontSize: '12px' },
  // Diagnostics: underline style + gutter icon, never colour alone (§3)
  '.cm-lintRange-error': { textDecoration: 'underline wavy var(--error)', backgroundImage: 'none' },
  '.cm-lintRange-warning': { textDecoration: 'underline dashed var(--warning)', backgroundImage: 'none' },
  '.cm-lintRange-info, .cm-lintRange-hint': { textDecoration: 'underline dotted var(--primary)', backgroundImage: 'none' },
});

export const latexHighlightStyle = HighlightStyle.define([
  { tag: [t.tagName, t.macroName], color: 'var(--code-command)' },
  { tag: t.keyword, color: 'var(--code-keyword)' },
  { tag: t.comment, color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: [t.special(t.variableName), t.number], color: 'var(--code-math)' },
  { tag: t.string, color: 'var(--code-string)' },
  { tag: [t.atom, t.labelName], color: 'var(--code-string)' },
  { tag: t.special(t.string), color: 'var(--code-citation)', fontWeight: '500' },
  { tag: [t.bracket, t.punctuation, t.operator], color: 'var(--code-delimiter)' },
  { tag: t.propertyName, color: 'var(--code-command)' },
  { tag: t.variableName, color: 'var(--foreground)' },
  { tag: t.invalid, color: 'var(--error)', textDecoration: 'underline wavy' },
]);

export const editorHighlighting = syntaxHighlighting(latexHighlightStyle);
