import { createJSONStorage, type StateStorage } from 'zustand/middleware';

/**
 * localStorage wrapper that never throws (private mode, disabled storage,
 * quota). Only for UI preferences/layout — never tokens or document text.
 */
const memory = new Map<string, string>();

export const safeLocalStorage: StateStorage = {
  getItem(name) {
    try {
      return globalThis.localStorage?.getItem(name) ?? memory.get(name) ?? null;
    } catch {
      return memory.get(name) ?? null;
    }
  },
  setItem(name, value) {
    memory.set(name, value);
    try {
      globalThis.localStorage?.setItem(name, value);
    } catch {
      /* ignore: preference stays in memory */
    }
  },
  removeItem(name) {
    memory.delete(name);
    try {
      globalThis.localStorage?.removeItem(name);
    } catch {
      /* ignore */
    }
  },
};

export const safeJSONStorage = createJSONStorage(() => safeLocalStorage);
