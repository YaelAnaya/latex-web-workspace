import { isMacPlatform } from '@/lib/platform';

/** Display labels for app shortcuts (UX brief §5). Bindings live in the editor keymap and useEditorShortcuts. */
const mod = () => (isMacPlatform() ? '⌘' : 'Ctrl+');
const shift = () => (isMacPlatform() ? '⇧' : 'Shift+');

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
} as const;
