import { useEffect, useState } from 'react';
import type { ProjectEditor } from '@/features/editor/lib/project-editor';
import type { ProjectSessionState, ProjectSessionUpdate } from '@/lib/api-contract';
import { safeLocalStorage } from '@/lib/storage';
import { ACTIVITIES, COMPACT_VIEWS, LAYOUT, PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { useSelectionStore } from '@/stores/selection-store';
import { putSession, sessionQueryOptions } from './api';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Project session restore + persistence (APP_FLOW §2.5): open tabs in
 * order, active file, cursor and scroll per tab, layout (and the viewer
 * blob owned by the PDF viewer). Server: `GET/PUT P/session`; localStorage
 * keeps an instant copy for when the API is slow or unreachable.
 */

const LOCAL_KEY = (projectId: string) => `latexws.session.v1.${projectId}`;
const SAVE_DEBOUNCE_MS = 1500;
const MAX_TABS = 50;

/* ---------- viewer blob (owned by features/viewer) ---------- */

const viewerState = new Map<string, Record<string, unknown>>();
const viewerListeners = new Set<(projectId: string) => void>();

/** For the PDF viewer: last persisted viewer state of the project (after restore). */
export function getSessionViewerState(projectId: string): Record<string, unknown> | null {
  return viewerState.get(projectId) ?? null;
}

/** For the PDF viewer: replace its blob (≤ 16 KiB JSON); persisted with the session (debounced). */
export function setSessionViewerState(projectId: string, viewer: Record<string, unknown>): void {
  viewerState.set(projectId, viewer);
  for (const listener of viewerListeners) listener(projectId);
}

/* ---------- layout (de)serialisation ---------- */

type LayoutSnapshot = ReturnType<typeof layoutSnapshot>;

function layoutSnapshot() {
  const s = useLayoutStore.getState();
  return {
    sidebarWidth: s.sidebarWidth,
    sidebarVisible: s.sidebarVisible,
    panelHeight: s.panelHeight,
    panelVisible: s.panelVisible,
    pdfVisible: s.pdfVisible,
    editorShare: s.editorShare,
    activity: s.activity,
    panelTab: s.panelTab,
    compactView: s.compactView,
  };
}

const oneOf = <T extends string>(values: Record<string, T>, value: unknown): T | undefined =>
  (Object.values(values) as unknown[]).includes(value) ? (value as T) : undefined;
const num = (value: unknown, min: number, max: number) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined);
const bool = (value: unknown) => (typeof value === 'boolean' ? value : undefined);

/** Validates an untrusted layout blob; unknown/invalid fields are ignored. */
export function parseLayout(raw: unknown): Partial<LayoutSnapshot> {
  if (typeof raw !== 'object' || raw === null) return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<LayoutSnapshot> = {};
  const set = <K extends keyof LayoutSnapshot>(key: K, value: LayoutSnapshot[K] | undefined) => {
    if (value !== undefined) out[key] = value;
  };
  set('sidebarWidth', num(r.sidebarWidth, LAYOUT.SIDEBAR.MIN, LAYOUT.SIDEBAR.MAX));
  set('panelHeight', num(r.panelHeight, LAYOUT.PANEL.MIN, LAYOUT.PANEL.MAX));
  set('editorShare', num(r.editorShare, 0.1, 0.9));
  set('sidebarVisible', bool(r.sidebarVisible));
  set('panelVisible', bool(r.panelVisible));
  set('pdfVisible', bool(r.pdfVisible));
  set('activity', oneOf(ACTIVITIES, r.activity));
  set('panelTab', oneOf(PANEL_TABS, r.panelTab));
  set('compactView', oneOf(COMPACT_VIEWS, r.compactView));
  return out;
}

interface LocalCopy {
  savedAt: string;
  session: ProjectSessionUpdate;
}

function readLocal(projectId: string): LocalCopy | null {
  try {
    const raw = safeLocalStorage.getItem(LOCAL_KEY(projectId));
    if (typeof raw !== 'string') return null;
    const parsed = JSON.parse(raw) as LocalCopy;
    return parsed && typeof parsed.savedAt === 'string' && parsed.session ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocal(projectId: string, session: ProjectSessionUpdate): void {
  try {
    void safeLocalStorage.setItem(LOCAL_KEY(projectId), JSON.stringify({ savedAt: new Date().toISOString(), session } satisfies LocalCopy));
  } catch {
    /* ignore */
  }
}

/** Builds the PUT body from the live editor state. */
export function buildSessionUpdate(projectEditor: ProjectEditor, viewer: Record<string, unknown>): ProjectSessionUpdate {
  const { session } = projectEditor;
  const tabs = session.paths().slice(0, MAX_TABS).map((path) => {
    const cursor = session.getCursor(path) ?? { line: 0, character: 0 };
    const scrollTop = session.getScrollTop(path);
    return { path, cursor, scrollTop: scrollTop !== null && scrollTop >= 0 ? Math.round(scrollTop) : 0 };
  });
  return { activePath: session.getActivePath(), tabs, layout: layoutSnapshot(), viewer };
}

/** Pick the newer of server and local copies (local wins only when strictly newer). */
function chooseSession(server: ProjectSessionState | null, local: LocalCopy | null): ProjectSessionUpdate | null {
  if (server && (!local || !server.updatedAt || server.updatedAt >= local.savedAt)) {
    return { activePath: server.activePath, tabs: server.tabs, layout: server.layout, viewer: server.viewer };
  }
  return local?.session ?? null;
}

/**
 * Restores once per mount, then persists changes (debounced). Returns
 * `restored` so callers can defer work (e.g. recovery prompts) until tabs exist.
 */
export function useProjectSession(projectId: string, projectEditor: ProjectEditor): { restored: boolean } {
  const queryClient = useQueryClient();
  const [restored, setRestored] = useState(false);

  /* restore */
  useEffect(() => {
    let cancelled = false;
    const { session, documents } = projectEditor;
    (async () => {
      const local = readLocal(projectId);
      const server: ProjectSessionState | null = await queryClient.fetchQuery(sessionQueryOptions(projectId)).catch(() => null);
      if (cancelled) return;
      const chosen = chooseSession(server, local);
      if (chosen) {
        const layout = parseLayout(chosen.layout);
        if (Object.keys(layout).length > 0) useLayoutStore.setState(layout);
        if (chosen.viewer && typeof chosen.viewer === 'object') viewerState.set(projectId, chosen.viewer as Record<string, unknown>);
        for (const tab of chosen.tabs ?? []) {
          if (cancelled) return;
          if (session.has(tab.path)) continue;
          const outcome = await documents.open(tab.path, { activate: false });
          if (cancelled) return;
          if (outcome !== 'opened') continue;
          session.setSelection(tab.path, tab.cursor, tab.cursor, { scroll: 'center' });
        }
        const active = chosen.activePath && session.has(chosen.activePath) ? chosen.activePath : session.paths()[0];
        if (active) {
          session.activate(active);
          const tab = chosen.tabs?.find((t) => t.path === active);
          if (tab && tab.scrollTop) requestAnimationFrame(() => session.setScrollTop(active, tab.scrollTop ?? 0));
        }
      }
      if (!cancelled) setRestored(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, projectEditor, queryClient]);

  /* persist */
  useEffect(() => {
    if (!restored) return;
    const { session } = projectEditor;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSent = '';
    const save = () => {
      timer = null;
      const body = buildSessionUpdate(projectEditor, viewerState.get(projectId) ?? {});
      const serialized = JSON.stringify(body);
      if (serialized === lastSent) return;
      writeLocal(projectId, body);
      void putSession(projectId, body)
        .then(() => {
          lastSent = serialized;
        })
        .catch(() => undefined);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_DEBOUNCE_MS);
    };
    const offSession = session.subscribe(schedule);
    const offCursor = useSelectionStore.subscribe((s, prev) => {
      if (s.cursor !== prev.cursor) schedule();
    });
    const offLayout = useLayoutStore.subscribe(schedule);
    const onViewer = (id: string) => id === projectId && schedule();
    viewerListeners.add(onViewer);
    const onPageHide = () => writeLocal(projectId, buildSessionUpdate(projectEditor, viewerState.get(projectId) ?? {}));
    window.addEventListener('pagehide', onPageHide);
    return () => {
      offSession();
      offCursor();
      offLayout();
      viewerListeners.delete(onViewer);
      window.removeEventListener('pagehide', onPageHide);
      if (timer) {
        clearTimeout(timer);
        save();
      }
    };
  }, [restored, projectId, projectEditor]);

  return { restored };
}
