import { create } from 'zustand';

interface CommandState {
  /** The ⌘K command menu. */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  /** The "new project" dialog opened from the command menu or N P. */
  newProjectOpen: boolean;
  setNewProjectOpen: (open: boolean) => void;
  /** The sidebar's inline "new workspace" row, requested from the command menu or N E. */
  creatingWorkspace: boolean;
  setCreatingWorkspace: (creating: boolean) => void;
}

/** Transient app-wide UI requests (not persisted). */
export const useCommandStore = create<CommandState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  newProjectOpen: false,
  setNewProjectOpen: (newProjectOpen) => set({ newProjectOpen }),
  creatingWorkspace: false,
  setCreatingWorkspace: (creatingWorkspace) => set({ creatingWorkspace }),
}));
