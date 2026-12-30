import { create } from 'zustand';

export const CONNECTION = { ONLINE: 'online', RECONNECTING: 'reconnecting', OFFLINE: 'offline' } as const;
export type ConnectionStatus = (typeof CONNECTION)[keyof typeof CONNECTION];

interface ConnectionState {
  status: ConnectionStatus;
  setStatus: (status: ConnectionStatus) => void;
}

/**
 * Connection indicator (UX brief §8). Fed by browser online/offline events
 * (see useConnectionMonitor) and by the project events WebSocket
 * (see features/editor/use-project-editor.ts; epoch/seq tracking lives in editor-shell/lib/events.ts).
 */
export const useConnectionStore = create<ConnectionState>()((set) => ({
  status: typeof navigator !== 'undefined' && navigator.onLine === false ? CONNECTION.OFFLINE : CONNECTION.ONLINE,
  setStatus: (status) => set({ status }),
}));
