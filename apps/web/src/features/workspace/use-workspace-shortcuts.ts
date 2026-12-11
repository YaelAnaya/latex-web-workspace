import { useEffect, useEffectEvent } from 'react';
import { hasModKey } from '@/lib/platform';

export interface WorkspaceShortcutHandlers {
  save: () => void;
  saveAll: () => void;
  build: () => void;
  /** Forward SyncTeX from the active editor cursor (Mod+Shift+Enter). */
  forwardSync?: () => void;
  toggleSidebar: () => void;
  togglePanel: () => void;
  insertEquation: () => void;
  insertTable: () => void;
}

/**
 * Workspace-level shortcuts (UX brief §5) for when focus is outside the
 * editor. Events already handled by CodeMirror (defaultPrevented) are ignored,
 * so there is a single keymap per context.
 */
export function useWorkspaceShortcuts(handlers: WorkspaceShortcutHandlers): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !hasModKey(event)) return;
    let action: (() => void) | null = null;
    if (event.altKey) {
      // Builders: matched on the physical key because Option composes characters on macOS.
      if (!event.shiftKey && event.code === 'KeyM') action = handlers.insertEquation;
      else if (!event.shiftKey && event.code === 'KeyT') action = handlers.insertTable;
      if (!action) return;
      event.preventDefault();
      action();
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 's') action = event.shiftKey ? handlers.saveAll : handlers.save;
    else if (key === 'enter') action = event.shiftKey ? (handlers.forwardSync ?? null) : handlers.build;
    else if (key === 'b' && !event.shiftKey) action = handlers.toggleSidebar;
    else if (key === 'j' && !event.shiftKey) action = handlers.togglePanel;
    if (!action) return;
    event.preventDefault();
    action();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
