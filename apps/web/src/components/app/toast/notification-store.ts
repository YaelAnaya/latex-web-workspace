import { create } from 'zustand';
import type { ToastInput, ToastTone } from './toast-store';

/** A toast kept for later: the activity stack lists them as "Avisos". In memory for the session. */
export interface AppNotification {
  id: number;
  tone: ToastTone;
  title: string;
  description?: string;
  /** What it concerns (e.g. the project name); toasts don't show it, the log does. */
  scope?: string;
  action?: ToastInput['action'];
  at: number;
  read: boolean;
}

const MAX_LOGGED = 50;

interface NotificationState {
  items: AppNotification[];
  log: (input: ToastInput) => void;
  markAllRead: () => void;
  dismiss: (id: number) => void;
  clear: () => void;
}

let nextId = 1;

export const useNotificationStore = create<NotificationState>((set) => ({
  items: [],
  log: ({ tone, title, description, scope, action }) =>
    set((s) => ({ items: [{ id: nextId++, tone, title, description, scope, action, at: Date.now(), read: false }, ...s.items].slice(0, MAX_LOGGED) })),
  markAllRead: () => set((s) => (s.items.some((n) => !n.read) ? { items: s.items.map((n) => (n.read ? n : { ...n, read: true })) } : s)),
  dismiss: (id) => set((s) => ({ items: s.items.filter((n) => n.id !== id) })),
  clear: () => set({ items: [] }),
}));

export const useUnreadCount = () => useNotificationStore((s) => s.items.reduce((count, n) => count + (n.read ? 0 : 1), 0));
