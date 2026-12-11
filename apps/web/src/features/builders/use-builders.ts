import { useState, useSyncExternalStore } from 'react';
import { LANGUAGE_IDS } from '@/features/editor/lib/languages';
import type { EditorSession, SessionSnapshot } from '@/features/editor/lib/editor-session';
import { insertSnippet, padBlock, rangeGuardHolds, type InsertFailure } from '@/features/editor/lib/insert-snippet';
import { BUILDER_KIND, captureBuilderContext, type BuilderContext, type BuilderKind } from './lib/builder-session';

export interface BuilderRequest {
  /** Changes on every open, so dialogs remount with fresh state. */
  id: number;
  kind: BuilderKind;
  context: BuilderContext;
}

export interface InsertOptions {
  /** Own-line output (table, equation environment): pad with newlines when sharing a line. */
  block: boolean;
}

export type InsertOutcome = { ok: true } | { ok: false; reason: InsertFailure | 'no-editor' };

export interface BuildersController {
  /** A .tex document is active. */
  canInsert: boolean;
  request: BuilderRequest | null;
  open: (kind: BuilderKind) => void;
  /** Closes without touching the document; focus returns to the editor. */
  cancel: () => void;
  /** One undo step; keeps the dialog open (returns the reason) when the document changed. */
  insert: (text: string, options: InsertOptions) => InsertOutcome;
  /** Re-freezes the range from the current selection. False when there is no .tex document to target. */
  revalidate: () => boolean;
  /** Called by the dialog once Radix has finished closing, to land focus in the editor. */
  restoreFocus: () => void;
}

let nextId = 1;

export function useBuilders(session: EditorSession): BuildersController {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [request, setRequest] = useState<BuilderRequest | null>(null);
  const isLatexActive = (s: SessionSnapshot) => s.tabs.find((tab) => tab.path === s.activePath)?.languageId === LANGUAGE_IDS.LATEX;
  const canInsert = isLatexActive(snapshot);

  const capture = (kind: BuilderKind): BuilderContext | null => {
    const path = session.getActivePath();
    const state = path ? session.getState(path) : null;
    if (!path || !state || !session.getActiveView() || !isLatexActive(session.getSnapshot())) return null;
    return captureBuilderContext(kind, path, state);
  };

  const open = (kind: BuilderKind) => {
    if (request || !canInsert) return;
    const context = capture(kind);
    if (context) setRequest({ id: nextId++, kind, context });
  };

  const restoreFocus = () => session.getActiveView()?.focus();

  return {
    canInsert,
    request,
    open,
    cancel: () => setRequest(null),
    restoreFocus,
    insert: (text, { block }) => {
      const view = session.getActiveView();
      if (!request || !view || session.getActivePath() !== request.context.path) return { ok: false, reason: 'stale' };
      const { guard } = request.context;
      if (!rangeGuardHolds(view.state, guard)) return { ok: false, reason: 'stale' };
      const result = insertSnippet(view, {
        ...guard,
        text: block ? padBlock(view.state, guard.from, guard.to, text) : text,
      });
      if (result.ok) setRequest(null);
      return result.ok ? { ok: true } : { ok: false, reason: result.reason };
    },
    revalidate: () => {
      if (!request) return false;
      const context = capture(request.kind);
      if (!context) return false;
      setRequest({ ...request, context });
      return true;
    },
  };
}

export { BUILDER_KIND };
