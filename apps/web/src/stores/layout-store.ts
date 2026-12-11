import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { clamp } from '@/lib/clamp';
import { safeJSONStorage } from '@/lib/storage';

/** Pixel constraints from docs/UX_UI_DESIGN_BRIEF.md §2. */
export const LAYOUT = {
  TOOLBAR: 48,
  RAIL: 44,
  STATUS: 24,
  SIDEBAR: { MIN: 180, MAX: 420, DEFAULT: 248 },
  PANEL: { MIN: 96, MAX: 420, DEFAULT: 180 },
  /** Editor share of the editor+PDF area (0..1) */
  SPLIT: { DEFAULT: 0.5 },
  PANE_MIN: 320,
} as const;

export const ACTIVITIES = {
  EXPLORER: 'explorer',
  OUTLINE: 'outline',
  BIBLIOGRAPHY: 'bibliography',
  GIT: 'git',
  PROPOSALS: 'proposals',
} as const;
export type Activity = (typeof ACTIVITIES)[keyof typeof ACTIVITIES];

export const PANEL_TABS = { PROBLEMS: 'problems', BUILD_LOG: 'buildLog', REFERENCES: 'references' } as const;
export type PanelTab = (typeof PANEL_TABS)[keyof typeof PANEL_TABS];

export const COMPACT_VIEWS = { EDITOR: 'editor', PDF: 'pdf' } as const;
export type CompactView = (typeof COMPACT_VIEWS)[keyof typeof COMPACT_VIEWS];

interface LayoutState {
  sidebarWidth: number;
  sidebarVisible: boolean;
  panelHeight: number;
  panelVisible: boolean;
  pdfVisible: boolean;
  editorShare: number;
  activity: Activity;
  panelTab: PanelTab;
  /** Which pane is shown when the window is too narrow for both. */
  compactView: CompactView;
  setSidebarWidth: (px: number) => void;
  setPanelHeight: (px: number) => void;
  setEditorShare: (share: number) => void;
  toggleSidebar: () => void;
  togglePanel: () => void;
  togglePdf: () => void;
  /** Clicking the active activity collapses the sidebar (editor convention). */
  selectActivity: (activity: Activity) => void;
  showPanelTab: (tab: PanelTab) => void;
  setCompactView: (view: CompactView) => void;
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      sidebarWidth: LAYOUT.SIDEBAR.DEFAULT,
      sidebarVisible: true,
      panelHeight: LAYOUT.PANEL.DEFAULT,
      panelVisible: true,
      pdfVisible: true,
      editorShare: LAYOUT.SPLIT.DEFAULT,
      activity: ACTIVITIES.EXPLORER,
      panelTab: PANEL_TABS.PROBLEMS,
      compactView: COMPACT_VIEWS.EDITOR,
      setSidebarWidth: (px) => set({ sidebarWidth: clamp(px, LAYOUT.SIDEBAR.MIN, LAYOUT.SIDEBAR.MAX) }),
      setPanelHeight: (px) => set({ panelHeight: clamp(px, LAYOUT.PANEL.MIN, LAYOUT.PANEL.MAX) }),
      setEditorShare: (share) => set({ editorShare: clamp(share, 0.1, 0.9) }),
      toggleSidebar: () => set((s) => ({ sidebarVisible: !s.sidebarVisible })),
      togglePanel: () => set((s) => ({ panelVisible: !s.panelVisible })),
      togglePdf: () => set((s) => ({ pdfVisible: !s.pdfVisible })),
      selectActivity: (activity) =>
        set((s) =>
          s.activity === activity && s.sidebarVisible
            ? { sidebarVisible: false }
            : { activity, sidebarVisible: true },
        ),
      showPanelTab: (tab) => set({ panelTab: tab, panelVisible: true }),
      setCompactView: (view) => set({ compactView: view }),
    }),
    {
      // Pane sizes and visibility are a per-browser UI preference kept in localStorage. Open
      // tabs and the viewer state are per project and live in the server-side workspace
      // session (features/recovery/use-workspace-session.ts).
      name: 'latexws.layout.v1',
      storage: safeJSONStorage,
      version: 1,
      partialize: (s) => ({
        sidebarWidth: s.sidebarWidth,
        sidebarVisible: s.sidebarVisible,
        panelHeight: s.panelHeight,
        panelVisible: s.panelVisible,
        pdfVisible: s.pdfVisible,
        editorShare: s.editorShare,
        activity: s.activity,
        panelTab: s.panelTab,
        compactView: s.compactView,
      }),
    },
  ),
);
