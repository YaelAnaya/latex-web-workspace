import { create } from 'zustand';

export const ACTIVITY_FILTERS = { ALL: 'all', PROBLEMS: 'problems', NOTIFICATIONS: 'notifications', SERVER: 'server' } as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[keyof typeof ACTIVITY_FILTERS];

interface ActivityState {
  open: boolean;
  filter: ActivityFilter;
  setFilter: (filter: ActivityFilter) => void;
  /** Status-bar segment: opens the stack on that filter; the same segment again closes it. */
  toggle: (filter: ActivityFilter) => void;
  close: () => void;
  /** Problems hidden for the session (ids carry the build, so the next build shows them again). */
  dismissed: ReadonlySet<string>;
  dismissProblem: (id: string) => void;
}

/** Activity stack (problems, notifications, server) opened from the status bar. */
export const useActivityStore = create<ActivityState>((set) => ({
  open: false,
  filter: ACTIVITY_FILTERS.ALL,
  setFilter: (filter) => set({ filter }),
  toggle: (filter) => set((s) => (s.open && s.filter === filter ? { open: false } : { open: true, filter })),
  close: () => set({ open: false }),
  dismissed: new Set(),
  dismissProblem: (id) => set((s) => ({ dismissed: new Set(s.dismissed).add(id) })),
}));
