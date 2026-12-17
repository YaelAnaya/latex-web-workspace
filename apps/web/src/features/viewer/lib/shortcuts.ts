import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { isMacPlatform } from '@/lib/platform';

const mod = () => (isMacPlatform() ? '⌘' : 'Ctrl+');

/** Display labels for the PDF pane shortcuts (active while the pointer or focus is in the pane). */
export const PDF_SHORTCUT_LABELS = {
  zoomIn: () => `${mod()}=`,
  zoomOut: () => `${mod()}−`,
  fitWidth: () => `${mod()}0`,
  search: () => SHORTCUT_LABELS.find(),
} as const;
