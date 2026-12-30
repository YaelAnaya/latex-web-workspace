import { useNavigate } from '@tanstack/react-router';
import { ArchiveIcon, FolderClosedIcon, FolderPlusIcon, LibraryBigIcon, PlusIcon, Settings2Icon, TelescopeIcon, Trash2Icon, type LucideIcon } from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { useCommandStore } from '@/stores/command-store';
import { useShellStore } from '@/stores/shell-store';
import { VIEW_FILTER_ID } from '../ViewHeader';

export const VIEW_ROUTES = ['/projects', '/library', '/research', '/archive', '/trash', '/config'] as const;
export type ViewRoute = (typeof VIEW_ROUTES)[number];

export interface ViewCommand {
  id: 'projects' | 'library' | 'research' | 'archive' | 'trash' | 'config';
  to: ViewRoute;
  icon: LucideIcon;
  /** Two-key sequence, e.g. G P. */
  keys: [string, string];
}

/** "Go to" views: reachable by search in the command menu and by G-sequences anywhere. */
export const VIEW_COMMANDS: ViewCommand[] = [
  { id: 'projects', to: '/projects', icon: FolderClosedIcon, keys: ['G', 'P'] },
  { id: 'library', to: '/library', icon: LibraryBigIcon, keys: ['G', 'B'] },
  { id: 'research', to: '/research', icon: TelescopeIcon, keys: ['G', 'I'] },
  { id: 'archive', to: '/archive', icon: ArchiveIcon, keys: ['G', 'A'] },
  { id: 'trash', to: '/trash', icon: Trash2Icon, keys: ['G', 'T'] },
  { id: 'config', to: '/config', icon: Settings2Icon, keys: ['G', 'C'] },
];

export interface ActionCommand {
  id: 'newProject' | 'newSpace';
  icon: LucideIcon;
  keys: [string, string];
}

export const ACTION_COMMANDS: ActionCommand[] = [
  { id: 'newProject', icon: PlusIcon, keys: ['N', 'P'] },
  { id: 'newSpace', icon: FolderPlusIcon, keys: ['N', 'E'] },
];

/** Runs a command; shared by the command menu and the global key sequences. */
export function useRunCommand() {
  const navigate = useNavigate();
  return (id: ViewCommand['id'] | ActionCommand['id']) => {
    const view = VIEW_COMMANDS.find((v) => v.id === id);
    if (view) return void navigate({ to: view.to });
    const store = useCommandStore.getState();
    if (id === 'newProject') return store.setNewProjectOpen(true);
    if (id === 'newSpace') {
      // The inline creation row lives in the sidebar of the root views; open it there.
      const shell = useShellStore.getState();
      if (shell.sidebarCollapsed) shell.toggleSidebar();
      if (!/^\/(projects|library|research|archive|trash|config|spaces)(\/|$)/.test(window.location.pathname) || /^\/projects\/[^/]+$/.test(window.location.pathname)) void navigate({ to: '/projects' });
      store.setCreatingSpace(true);
    }
  };
}

const SEQUENCE_MS = 900;

/**
 * App-wide keys: ⌘K toggles the command menu; `/` focuses the view filter; G P / G B / G I / G A / G T / G C go to a view and N P / N E
 * create, when focus is not in a text field (the editor is contenteditable, so typing there is safe).
 */
export function useGlobalCommandKeys() {
  const run = useRunCommand();
  const prefix = useRef<{ key: string; at: number } | null>(null);
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      useCommandStore.getState().toggle();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || t.closest('[role="dialog"],[role="menu"],[role="listbox"]'))) return;
    if (e.key === '/') {
      // `/` jumps to the current view's filter, when the view has one.
      const filter = document.getElementById(VIEW_FILTER_ID);
      if (filter) {
        e.preventDefault();
        filter.focus();
      }
      return;
    }
    const key = e.key.toUpperCase();
    const p = prefix.current;
    if (p && performance.now() - p.at < SEQUENCE_MS) {
      prefix.current = null;
      const hit = [...VIEW_COMMANDS, ...ACTION_COMMANDS].find((c) => c.keys[0] === p.key && c.keys[1] === key);
      if (hit) {
        e.preventDefault();
        run(hit.id);
      }
      return;
    }
    prefix.current = key === 'G' || key === 'N' ? { key, at: performance.now() } : null;
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}

/** Accent- and case-insensitive match. */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
