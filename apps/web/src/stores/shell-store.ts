import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { clamp } from '@/lib/clamp';
import { safeJSONStorage } from '@/lib/storage';

/** How many workspaces the sidebar lists before collapsing the rest into "N more". */
export const SIDEBAR_WORKSPACES = { MIN: 3, MAX: 15, DEFAULT: 5 } as const;

interface ShellState {
  sidebarCollapsed: boolean;
  sidebarWorkspaces: number;
  toggleSidebar: () => void;
  setSidebarWorkspaces: (count: number) => void;
}

/** App shell layout (per browser, like the other UI preferences). */
export const useShellStore = create<ShellState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      sidebarWorkspaces: SIDEBAR_WORKSPACES.DEFAULT,
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSidebarWorkspaces: (count) => set({ sidebarWorkspaces: clamp(Math.round(count), SIDEBAR_WORKSPACES.MIN, SIDEBAR_WORKSPACES.MAX) }),
    }),
    {
      name: 'latexws.shell.v1',
      storage: safeJSONStorage,
      version: 1,
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ShellState>;
        return {
          ...current,
          sidebarCollapsed: typeof p.sidebarCollapsed === 'boolean' ? p.sidebarCollapsed : current.sidebarCollapsed,
          sidebarWorkspaces:
            typeof p.sidebarWorkspaces === 'number'
              ? clamp(p.sidebarWorkspaces, SIDEBAR_WORKSPACES.MIN, SIDEBAR_WORKSPACES.MAX)
              : current.sidebarWorkspaces,
        };
      },
    },
  ),
);
