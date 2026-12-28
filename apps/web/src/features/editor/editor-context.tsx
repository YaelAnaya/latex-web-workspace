import { createContext, use, useSyncExternalStore } from 'react';
import type { DocVersion, Range } from '@/lib/api-contract';
import type { EditorSession, SessionSnapshot } from './lib/editor-session';

export const EditorSessionContext = createContext<EditorSession | null>(null);

export function useEditorSessionInstance(): EditorSession {
  const session = use(EditorSessionContext);
  if (!session) throw new Error('useEditorSessionInstance must be used inside <EditorSessionContext>');
  return session;
}

/** Tab metadata (no text) — re-renders only when tabs/dirty/active change. */
export function useEditorTabs(): SessionSnapshot {
  const session = useEditorSessionInstance();
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}

/* ------------------------------------------------------------------------ */
/* Cross-feature editor API (stable; used by build/viewer/problems panels)   */
/* ------------------------------------------------------------------------ */

/** A project-relative location; `range` is 0-based UTF-16, end-exclusive. */
export interface EditorLocation {
  path: string;
  range: Range;
}

export interface RevealOptions {
  /** Move keyboard focus into the editor (default true). */
  focus?: boolean;
  /** Push the current position onto the back/forward history first (default true). */
  record?: boolean;
}

type RevealHandler = (location: EditorLocation, options: RevealOptions) => Promise<boolean>;

let revealHandler: RevealHandler | null = null;

/** The project editor installs the handler that opens the file (if needed) and selects the range. */
export function registerRevealHandler(handler: RevealHandler): () => void {
  revealHandler = handler;
  return () => {
    if (revealHandler === handler) revealHandler = null;
  };
}

/**
 * Opens `path` in a tab if needed, selects `range` and scrolls it into view.
 * Resolves `false` when no project editor is mounted or the file cannot be opened.
 */
export function revealLocation(location: EditorLocation, options: RevealOptions = {}): Promise<boolean> {
  if (!revealHandler) return Promise.resolve(false);
  return revealHandler(location, options);
}

export interface ActiveDocument {
  path: string;
  /** LSP identity `(generation, version)` of the buffer. */
  version: DocVersion;
  dirty: boolean;
  /** Disk hash the buffer is based on (what a save would `If-Match`). */
  baseHash: string | null;
}

/**
 * Active document identity; re-renders on tab switches, dirty changes and
 * every buffer version change (keep consumers small).
 */
export function useActiveDocument(): ActiveDocument | null {
  const session = useEditorSessionInstance();
  const key = useSyncExternalStore(
    (listener) => {
      const offTabs = session.subscribe(listener);
      const offDocs = session.addDocumentListener({ changed: listener });
      return () => {
        offTabs();
        offDocs();
      };
    },
    () => activeKey(session),
    () => '',
  );
  if (!key) return null;
  const path = session.getActivePath()!;
  return { path, version: session.getDocumentVersion(path)!, dirty: session.isDirty(path), baseHash: session.getBaseHash(path) };
}

function activeKey(session: EditorSession): string {
  const path = session.getActivePath();
  if (!path) return '';
  const v = session.getDocumentVersion(path);
  return `${path}\u0000${v?.generation}\u0000${v?.version}\u0000${session.isDirty(path) ? 1 : 0}\u0000${session.getBaseHash(path)}`;
}

/** Paths with unsaved changes, in tab order. */
export function useDirtyPaths(): readonly string[] {
  const { tabs } = useEditorTabs();
  return tabs.filter((t) => t.dirty).map((t) => t.path);
}
