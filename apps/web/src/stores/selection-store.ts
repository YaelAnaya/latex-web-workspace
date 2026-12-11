import { create } from 'zustand';

export interface CursorPosition {
  /** 1-based for display */
  line: number;
  col: number;
}

interface SelectionState {
  /** Path of the active editor tab (project-relative), mirrored for status bar / explorer highlight. */
  activePath: string | null;
  cursor: CursorPosition | null;
  setActive: (path: string | null) => void;
  setCursor: (cursor: CursorPosition | null) => void;
}

/** Selection-only state; never document text (CodeMirror owns the buffer). */
export const useSelectionStore = create<SelectionState>()((set) => ({
  activePath: null,
  cursor: null,
  setActive: (activePath) => set({ activePath }),
  setCursor: (cursor) => set({ cursor }),
}));
