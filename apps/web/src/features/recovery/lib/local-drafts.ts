import type { Eol } from '@/lib/api-contract';

/**
 * IndexedDB fallback for drafts while the API is unreachable or refuses them
 * (e.g. `DRAFT_RECOVERY_PENDING`) (TRD §3, UX §8). One copy per generation,
 * so a later session never replaces an earlier session's copy. Best effort: every operation swallows errors (private mode, quota, blocked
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
  /** Stores one copy per (project, path, generation); an older version of the same generation never replaces a newer one. */
  put(draft: LocalDraft): Promise<boolean>;
  /** The copy of `generation`, or the most recent copy of any generation when omitted. */
  get(projectId: string, path: string, generation?: string): Promise<LocalDraft | null>;
  list(projectId: string): Promise<LocalDraft[]>;
  /**
   * Deletes the copy of `generation` (every generation's copy when omitted),
   * each only when its stored version is ≤ `upToVersion` (when given).
   */
  remove(projectId: string, path: string, upToVersion?: number, generation?: string): Promise<void>;
}

const DB_NAME = 'latexws-drafts';
/** v1 kept one copy per path, so a new session could replace an older session's draft. */
const LEGACY_STORE = 'drafts';
const STORE = 'drafts-by-generation';
const DB_VERSION = 2;

const newest = (drafts: readonly LocalDraft[]): LocalDraft | null =>
  drafts.reduce<LocalDraft | null>((best, d) => (best === null || d.updatedAt > best.updatedAt ? d : best), null);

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

function upgrade(request: IDBOpenDBRequest): void {
  const db = request.result;
  if (db.objectStoreNames.contains(STORE)) return;
  const store = db.createObjectStore(STORE, { keyPath: ['projectId', 'path', 'generation'] });
  store.createIndex('projectId', 'projectId');
  store.createIndex('projectPath', ['projectId', 'path']);
  if (!db.objectStoreNames.contains(LEGACY_STORE)) return;
  // Migrate v1 copies (same versionchange transaction), then drop the old store.
  const legacy = request.transaction!.objectStore(LEGACY_STORE).getAll();
  legacy.onsuccess = () => {
    for (const draft of legacy.result as LocalDraft[]) store.put(draft);
    db.deleteObjectStore(LEGACY_STORE);
  };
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
        request.onupgradeneeded = () => upgrade(request);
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
        const existing = (await promisify(store.get([draft.projectId, draft.path, draft.generation]))) as LocalDraft | undefined;
        // Never replace a newer local copy of the same generation.
        if (existing && existing.bufferVersion > draft.bufferVersion) {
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
    async get(projectId, path, generation) {
      try {
        const db = await open();
        if (!db) return null;
        const store = db.transaction(STORE, 'readonly').objectStore(STORE);
        if (generation !== undefined) return ((await promisify(store.get([projectId, path, generation]))) as LocalDraft | undefined) ?? null;
        return newest((await promisify(store.index('projectPath').getAll([projectId, path]))) as LocalDraft[]);
      } catch {
        return null;
      }
    },
    async list(projectId) {
      try {
        const db = await open();
        if (!db) return [];
        const tx = db.transaction(STORE, 'readonly');
        return (await promisify(tx.objectStore(STORE).index('projectId').getAll(projectId))) as LocalDraft[];
      } catch {
        return [];
      }
    },
    async remove(projectId, path, upToVersion, generation) {
      try {
        const db = await open();
        if (!db) return;
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const copies =
          generation !== undefined
            ? [(await promisify(store.get([projectId, path, generation]))) as LocalDraft | undefined]
            : ((await promisify(store.index('projectPath').getAll([projectId, path]))) as LocalDraft[]);
        for (const copy of copies) {
          if (!copy || (upToVersion !== undefined && copy.bufferVersion > upToVersion)) continue;
          store.delete([projectId, path, copy.generation]);
        }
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
  const key = (projectId: string, path: string, generation: string) => `${projectId}\u0000${path}\u0000${generation}`;
  const copies = (projectId: string, path: string) => [...map.values()].filter((d) => d.projectId === projectId && d.path === path);
  return {
    async put(draft) {
      const existing = map.get(key(draft.projectId, draft.path, draft.generation));
      if (existing && existing.bufferVersion > draft.bufferVersion) return false;
      map.set(key(draft.projectId, draft.path, draft.generation), { ...draft });
      return true;
    },
    async get(projectId, path, generation) {
      if (generation !== undefined) return map.get(key(projectId, path, generation)) ?? null;
      return newest(copies(projectId, path));
    },
    async list(projectId) {
      return [...map.values()].filter((d) => d.projectId === projectId);
    },
    async remove(projectId, path, upToVersion, generation) {
      for (const copy of copies(projectId, path)) {
        if (generation !== undefined && copy.generation !== generation) continue;
        if (upToVersion !== undefined && copy.bufferVersion > upToVersion) continue;
        map.delete(key(projectId, path, copy.generation));
      }
    },
  };
}

let shared: LocalDraftStore | null = null;
export function localDraftStore(): LocalDraftStore {
  shared ??= createIndexedDbDraftStore();
  return shared;
}
