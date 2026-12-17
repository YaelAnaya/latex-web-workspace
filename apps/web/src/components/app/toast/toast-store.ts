import { create } from 'zustand';
import { useNotificationStore } from './notification-store';

export const TOAST_TONES = { SUCCESS: 'success', WARNING: 'warning', ERROR: 'error', INFO: 'info' } as const;
export type ToastTone = (typeof TOAST_TONES)[keyof typeof TOAST_TONES];

export interface ToastInput {
  tone: ToastTone;
  title: string;
  description?: string;
  action?: { label: string; run: () => void };
  /** Toasts sharing a key replace each other (e.g. one build outcome at a time). */
  key?: string;
  /** What it concerns (e.g. the project); not shown on the toast, only in the notification log. */
  scope?: string;
}

export interface Toast extends ToastInput {
  id: number;
}

/** At most this many toasts on screen; the oldest leaves first. */
const MAX_VISIBLE = 3;

interface ToastState {
  toasts: Toast[];
  push: (toast: ToastInput) => number;
  dismiss: (id: number) => void;
  clear: () => void;
}

let nextId = 1;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (input) => {
    const id = nextId++;
    // Every toast is also kept in the notification log (status bar → Avisos).
    useNotificationStore.getState().log(input);
    set((s) => ({ toasts: [...s.toasts.filter((t) => !input.key || t.key !== input.key), { ...input, id }].slice(-MAX_VISIBLE) }));
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  clear: () => set({ toasts: [] }),
}));

/** Imperative entry point, usable outside React render (mutation callbacks, effects). */
export const toast = (input: ToastInput) => useToastStore.getState().push(input);
