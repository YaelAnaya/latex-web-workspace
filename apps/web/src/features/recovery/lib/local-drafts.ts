import type { Eol } from '@/lib/api-contract';

/**
 * IndexedDB fallback for drafts while the API is unreachable (TRD §3, UX §8).
 * Best effort: every operation swallows errors (private mode, quota, blocked
 * storage) and resolves to an empty/neutral value. Same origin only; text is
 * stored without encryption, like the server drafts.
 */

export interface LocalDraft {
  projectId: string;
  path: string;
  text: string;
  baseHash: string | null;
  eol: Eol;
  bom: boolean;
  generation: string;
  bufferVersion: number;
  updatedAt: string;
}

export interface LocalDraftStore {
  put(draft: LocalDraft): Promise<boolean>;
  get(projectId: string, path: string): Promise<LocalDraft | null>;
  list(projectId: string): Promise<LocalDraft[]>;
  /** Deletes only when the stored version is ≤ `upToVersion` (when given). */
  remove(projectId: string, path: string, upToVersion?: number): Promise<void>;
}

const DB_NAME = 'latexws-drafts';
const STORE = 'drafts';
const DB_VERSION = 1;

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export function createIndexedDbDraftStore(factory: () => IDBFactory | undefined = () => globalThis.indexedDB): LocalDraftStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const open = (): Promise<IDBDatabase | null> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      let idb: IDBFactory | undefined;
      try {
        idb = factory();
      } catch {
        idb = undefined;
      }
      if (!idb) {
        resolve(null);
        return;
      }
      try {
        const request = idb.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const store = db.createObjectStore(STORE, { keyPath: ['projectId', 'path'] });
            store.createIndex('projectId', 'projectId');
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }).then((db) => {
      if (!db) dbPromise = null; // retry next time (storage may become available)
      return db;
    });
    return dbPromise;
  };

  return {
    async put(draft) {
      try {
        const db = await open();
        if (!db) return false;
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const existing = (await promisify(store.get([draft.projectId, draft.path]))) as LocalDraft | undefined;
        // Never replace a newer local copy of the same generation.
        if (existing && existing.generation === draft.generation && existing.bufferVersion > draft.bufferVersion) {
          await txDone(tx);
          return false;
        }
        store.put(draft);
        await txDone(tx);
        return true;
      } catch {
        return false;
      }
    },
    async get(projectId, path) {
      try {
        const db = await open();
        if (!db) return null;
        const tx = db.transaction(STORE, 'readonly');
        const value = (await promisify(tx.objectStore(STORE).get([projectId, path]))) as LocalDraft | undefined;
        return value ?? null;
      } catch {
        return null;
      }
    },
    async list(projectId) {
      try {
        const db = await open();
        if (!db) return [];
        const tx = db.transaction(STORE, 'readonly');
        const values = (await promisify(tx.objectStore(STORE).index('projectId').getAll(projectId))) as LocalDraft[];
        return values;
      } catch {
        return [];
      }
    },
    async remove(projectId, path, upToVersion) {
      try {
        const db = await open();
        if (!db) return;
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        if (upToVersion !== undefined) {
          const existing = (await promisify(store.get([projectId, path]))) as LocalDraft | undefined;
          if (existing && existing.bufferVersion > upToVersion) {
            await txDone(tx);
            return;
          }
        }
        store.delete([projectId, path]);
        await txDone(tx);
      } catch {
        /* best effort */
      }
    },
  };
}

/** In-memory store (tests, or when IndexedDB is unavailable). */
export function createMemoryDraftStore(): LocalDraftStore {
  const map = new Map<string, LocalDraft>();
  const key = (projectId: string, path: string) => `${projectId}\u0000${path}`;
  return {
    async put(draft) {
      const existing = map.get(key(draft.projectId, draft.path));
      if (existing && existing.generation === draft.generation && existing.bufferVersion > draft.bufferVersion) return false;
      map.set(key(draft.projectId, draft.path), { ...draft });
      return true;
    },
    async get(projectId, path) {
      return map.get(key(projectId, path)) ?? null;
    },
    async list(projectId) {
      return [...map.values()].filter((d) => d.projectId === projectId);
    },
    async remove(projectId, path, upToVersion) {
      const existing = map.get(key(projectId, path));
      if (existing && upToVersion !== undefined && existing.bufferVersion > upToVersion) return;
      map.delete(key(projectId, path));
    },
  };
}

let shared: LocalDraftStore | null = null;
export function localDraftStore(): LocalDraftStore {
  shared ??= createIndexedDbDraftStore();
  return shared;
}
