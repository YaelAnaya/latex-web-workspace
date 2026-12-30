import { isMacPlatform } from '@/lib/platform';

/** Display labels for app shortcuts (UX brief §5). Bindings live in the editor keymap and useEditorShortcuts. */
const mod = () => (isMacPlatform() ? '⌘' : 'Ctrl+');
const shift = () => (isMacPlatform() ? '⇧' : 'Shift+');
const alt = () => (isMacPlatform() ? '⌥' : 'Alt+');
const enter = () => (isMacPlatform() ? '↩' : 'Enter');

export const SHORTCUT_LABELS = {
  save: () => `${mod()}S`,
  saveAll: () => `${mod()}${shift()}S`,
  build: () => `${mod()}${isMacPlatform() ? '↩' : 'Enter'}`,
  forwardSync: () => `${mod()}${shift()}${isMacPlatform() ? '↩' : 'Enter'}`,
  find: () => `${mod()}F`,
  replace: () => (isMacPlatform() ? '⌘⌥F' : 'Ctrl+H'),
  definition: () => 'F12',
  commandDocs: () => `${mod()}I`,
  nextProblem: () => 'F8',
  previousProblem: () => `${shift()}F8`,
  quickFix: () => `${mod()}.`,
  references: () => `${shift()}F12`,
  toggleSidebar: () => `${mod()}B`,
  togglePanel: () => `${mod()}J`,
  insertEquation: () => (isMacPlatform() ? '⌘⌥M' : 'Ctrl+Alt+M'),
  insertTable: () => (isMacPlatform() ? '⌘⌥T' : 'Ctrl+Alt+T'),
  deleteLine: () => (isMacPlatform() ? '⌘⌫' : 'Ctrl+Shift+K'),
  duplicateLine: () => `${shift()}${alt()}↓`,
  moveLineUp: () => `${alt()}↑`,
  moveLineDown: () => `${alt()}↓`,
  insertLineBelow: () => `${alt()}${enter()}`,
  insertLineAbove: () => `${shift()}${alt()}${enter()}`,
  toggleComment: () => `${mod()}/`,
  indent: () => (isMacPlatform() ? '⇥' : 'Tab'),
  outdent: () => (isMacPlatform() ? '⇧⇥' : 'Shift+Tab'),
  selectNextOccurrence: () => `${mod()}D`,
  selectAllOccurrences: () => `${mod()}${shift()}L`,
  addCursorAbove: () => `${mod()}${alt()}↑`,
  addCursorBelow: () => `${mod()}${alt()}↓`,
  bold: () => `${mod()}${shift()}B`,
  italic: () => `${mod()}${shift()}I`,
  inlineMath: () => `${mod()}${shift()}M`,
  autocomplete: () => (isMacPlatform() ? '⌃Space' : 'Ctrl+Space'),
  goToLine: () => `${mod()}${alt()}G`,
  goBack: () => (isMacPlatform() ? '⌃-' : 'Alt+←'),
  goForward: () => (isMacPlatform() ? '⌃⇧-' : 'Alt+→'),
} as const;

export type ShortcutId = keyof typeof SHORTCUT_LABELS;

/** Sections of the shortcuts dialog. */
export const SHORTCUT_GROUPS = [
  { id: 'lines', items: ['deleteLine', 'duplicateLine', 'moveLineUp', 'moveLineDown', 'insertLineBelow', 'insertLineAbove', 'toggleComment', 'indent', 'outdent'] },
  { id: 'latex', items: ['bold', 'italic', 'inlineMath', 'insertEquation', 'insertTable', 'autocomplete', 'commandDocs'] },
  { id: 'selection', items: ['selectNextOccurrence', 'selectAllOccurrences', 'addCursorAbove', 'addCursorBelow'] },
  { id: 'file', items: ['save', 'saveAll', 'build', 'forwardSync', 'toggleSidebar', 'togglePanel'] },
  { id: 'navigate', items: ['find', 'replace', 'goToLine', 'definition', 'references', 'goBack', 'goForward', 'nextProblem', 'previousProblem', 'quickFix'] },
] as const satisfies readonly { id: string; items: readonly ShortcutId[] }[];
