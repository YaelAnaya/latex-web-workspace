import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { clamp } from '@/lib/clamp';
import { safeJSONStorage } from '@/lib/storage';

/** How many spaces the sidebar lists before collapsing the rest into "N more". */
export const SIDEBAR_SPACES = { MIN: 3, MAX: 15, DEFAULT: 5 } as const;

interface ShellState {
  sidebarCollapsed: boolean;
  sidebarSpaces: number;
  toggleSidebar: () => void;
  setSidebarSpaces: (count: number) => void;
}

/** App shell layout (per browser, like the other UI preferences). */
export const useShellStore = create<ShellState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      sidebarSpaces: SIDEBAR_SPACES.DEFAULT,
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSidebarSpaces: (count) => set({ sidebarSpaces: clamp(Math.round(count), SIDEBAR_SPACES.MIN, SIDEBAR_SPACES.MAX) }),
    }),
    {
      name: 'latexws.shell.v1',
      storage: safeJSONStorage,
      version: 1,
      merge: (persisted, current) => {
        // `sidebarWorkspaces` is the name this preference had before spaces (docs/GLOSSARY.md).
        const p = (persisted ?? {}) as Partial<ShellState> & { sidebarWorkspaces?: unknown };
        const stored = p.sidebarSpaces ?? p.sidebarWorkspaces;
        return {
          ...current,
          sidebarCollapsed: typeof p.sidebarCollapsed === 'boolean' ? p.sidebarCollapsed : current.sidebarCollapsed,
          sidebarSpaces:
            typeof stored === 'number'
              ? clamp(stored, SIDEBAR_SPACES.MIN, SIDEBAR_SPACES.MAX)
              : current.sidebarSpaces,
        };
      },
    },
  ),
);
