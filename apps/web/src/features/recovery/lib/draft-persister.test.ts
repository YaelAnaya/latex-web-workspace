import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { ApiError } from '@latexws/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft, DraftWriteRequest } from '@/lib/api-contract';
import { DRAFT_STORAGE, DraftPersister, type DraftSnapshot } from './draft-persister';
import { createIndexedDbDraftStore, createMemoryDraftStore, type LocalDraftStore } from './local-drafts';

const snap = (bufferVersion: number, text = `v${bufferVersion}`): DraftSnapshot => ({
  path: 'main.tex',
  text,
  baseHash: 'a'.repeat(64),
  eol: 'LF',
  bom: false,
  bufferVersion,
});

const networkError = () => new ApiError({ status: 0, code: 'NETWORK_ERROR', detail: 'offline', requestId: null, retryable: true });
const conflict = (code: string) => new ApiError({ status: 409, code, detail: code, requestId: null, retryable: false });

describe('DraftPersister', () => {
  let puts: DraftWriteRequest[];
  let put: (body: DraftWriteRequest) => Promise<Draft>;
  let local: LocalDraftStore;
  let generation: string | null;

  const make = (overrides: Partial<ConstructorParameters<typeof DraftPersister>[0]> = {}) =>
    new DraftPersister({
      projectId: 'p1',
      put: (body) => put(body),
      remove: async () => undefined,
      local,
      getGeneration: () => generation,
      debounceMs: 1000,
      ...overrides,
    });

  beforeEach(() => {
    puts = [];
    generation = 'lease-1';
    local = createMemoryDraftStore();
    put = async (body) => {
      puts.push(body);
      return { ...body, updatedAt: 'now', sizeBytes: body.text.length, diskHash: null } as Draft;
    };
  });

  afterEach(() => vi.useRealTimers());

  it('debounces ~1 s and sends only the latest snapshot', async () => {
    vi.useFakeTimers();
    const persister = make({ maxWaitMs: 10_000 }); // pure trailing debounce for this case
    let current = snap(1);
    persister.schedule('main.tex', () => current);
    vi.advanceTimersByTime(600);
    current = snap(2);
    persister.schedule('main.tex', () => current);
    vi.advanceTimersByTime(999);
    expect(puts).toHaveLength(0);
    current = snap(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ path: 'main.tex', text: 'v3', bufferVersion: 3, generation: 'lease-1', baseHash: 'a'.repeat(64) });
  });

  it('continuous typing is still written once the max wait (1 s) elapses (NFR-04 loss ≤ 2 s)', async () => {
    vi.useFakeTimers();
    const persister = make();
    let version = 0;
    // One edit every 100 ms for 3.5 s: a pure debounce would not write until typing stops.
    for (let t = 0; t < 3500; t += 100) {
      version += 1;
      const v = version;
      persister.schedule('main.tex', () => snap(v));
      await vi.advanceTimersByTimeAsync(100);
    }
    // Writes at ~1 s, ~2 s and ~3 s, each with the latest text at that moment.
    expect(puts.map((p) => p.bufferVersion)).toEqual([10, 20, 30]);
    // After the last edit the usual debounce applies (bounded by the max wait).
    await vi.advanceTimersByTimeAsync(1000);
    expect(puts.map((p) => p.bufferVersion)).toEqual([10, 20, 30, 35]);
  });

  it('a single edit is written after the debounce, and the max wait restarts after each write', async () => {
    vi.useFakeTimers();
    const persister = make();
    persister.schedule('main.tex', () => snap(1));
    await vi.advanceTimersByTimeAsync(999);
    expect(puts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(puts.map((p) => p.bufferVersion)).toEqual([1]);
    // A later edit gets a full debounce again (no stale max-wait deadline).
    await vi.advanceTimersByTimeAsync(5000);
    persister.schedule('main.tex', () => snap(2));
    await vi.advanceTimersByTimeAsync(999);
    expect(puts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(puts.map((p) => p.bufferVersion)).toEqual([1, 2]);
  });

  it('never sends a version that is not newer than the last accepted one', async () => {
    const persister = make();
    expect(await persister.write(snap(5))).toBe(DRAFT_STORAGE.SERVER);
    expect(await persister.write(snap(5))).toBe(DRAFT_STORAGE.SKIPPED);
    expect(await persister.write(snap(4))).toBe(DRAFT_STORAGE.SKIPPED);
    expect(await persister.write(snap(6))).toBe(DRAFT_STORAGE.SERVER);
    expect(puts.map((p) => p.bufferVersion)).toEqual([5, 6]);
  });

  it('treats DRAFT_VERSION_STALE as "server already has newer" without a local copy', async () => {
    put = async () => {
      throw conflict('DRAFT_VERSION_STALE');
    };
    const persister = make();
    expect(await persister.write(snap(3))).toBe(DRAFT_STORAGE.SKIPPED);
    expect(await local.list('p1')).toEqual([]);
    expect(await persister.write(snap(2))).toBe(DRAFT_STORAGE.SKIPPED);
  });

  it('serialises writes per path so versions reach the server in order', async () => {
    const order: number[] = [];
    put = async (body) => {
      await new Promise((r) => setTimeout(r, body.bufferVersion === 1 ? 20 : 0));
      order.push(body.bufferVersion);
      return body as unknown as Draft;
    };
    const persister = make({ debounceMs: 0 });
    persister.schedule('main.tex', () => snap(1));
    const first = persister.flush('main.tex');
    persister.schedule('main.tex', () => snap(2));
    const second = persister.flush('main.tex');
    await Promise.all([first, second]);
    expect(order).toEqual([1, 2]);
  });

  it('falls back to the local store when offline or without a lease, then flushes on reconnect', async () => {
    const onError = vi.fn();
    put = async () => {
      throw networkError();
    };
    const persister = make({ onError });
    expect(await persister.write(snap(1, 'offline edit'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(onError).not.toHaveBeenCalled(); // transport errors are expected, not reported
    expect((await local.get('p1', 'main.tex'))?.text).toBe('offline edit');

    generation = null; // lease lost/unknown: local only, no server call
    const before = puts.length;
    expect(await persister.write(snap(2, 'no lease'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(puts.length).toBe(before);

    // Back online with a lease: local drafts of this session go to the server and are removed locally.
    generation = 'lease-2';
    put = async (body) => {
      puts.push(body);
      return body as unknown as Draft;
    };
    expect(await persister.flushLocal()).toBe(1);
    expect(puts.at(-1)).toMatchObject({ text: 'no lease', bufferVersion: 2, generation: 'lease-2' });
    expect(await local.list('p1')).toEqual([]);
  });

  it('does not push local drafts left by earlier sessions (they go through recovery)', async () => {
    await local.put({ projectId: 'p1', path: 'old.tex', text: 'old', baseHash: null, eol: 'LF', bom: false, generation: 'old', bufferVersion: 9, updatedAt: 'x' });
    expect(await make().flushLocal()).toBe(0);
    expect(puts).toHaveLength(0);
    expect(await local.list('p1')).toHaveLength(1);
  });

  it('settles after a save: cancels pending writes and drops local copies up to that version', async () => {
    const remove = vi.fn(async () => undefined);
    const persister = make({ remove });
    generation = null;
    expect(await persister.write(snap(4, 'offline'))).toBe(DRAFT_STORAGE.LOCAL);
    generation = 'lease-1';
    // A copy left by an earlier session is recovery data: a save here never drops it.
    await local.put({ projectId: 'p1', path: 'main.tex', text: 'x', baseHash: null, eol: 'LF', bom: false, generation: 'g', bufferVersion: 4, updatedAt: 'x' });
    vi.useFakeTimers();
    persister.schedule('main.tex', () => snap(5));
    await persister.settled('main.tex', 5);
    await vi.advanceTimersByTimeAsync(2000);
    expect(puts).toHaveLength(0);
    expect(await local.get('p1', 'main.tex', 'local')).toBeNull();
    expect((await local.list('p1')).map((d) => d.generation)).toEqual(['g']);
    expect(remove).not.toHaveBeenCalled();
    await persister.settled('main.tex', 6, { deleteServer: true });
    expect(remove).toHaveBeenCalledWith({ path: 'main.tex', generation: 'lease-1', bufferVersion: 6 });
  });
});

describe('DraftPersister: recovery pending (FR-12)', () => {
  const FOREIGN = { path: 'main.tex', generation: 'crashed-tab', bufferVersion: 5, updatedAt: '2026-01-01T00:00:00Z', baseHash: 'a'.repeat(64) };
  let local: LocalDraftStore;
  let generation: string | null;
  let server: { generation: string; bufferVersion: number; text: string } | null;
  let puts: DraftWriteRequest[];
  let removed: { path: string; generation: string; bufferVersion: number }[];

  const recoveryPending = () =>
    new ApiError({ status: 409, code: 'DRAFT_RECOVERY_PENDING', detail: 'pending', requestId: null, retryable: false, extensions: { pendingDraft: { ...FOREIGN, ...server } } });

  /** Server model: a draft of another generation is only replaced when superseded exactly. */
  const put = async (body: DraftWriteRequest): Promise<Draft> => {
    puts.push(body);
    if (server && server.generation !== body.generation) {
      const s = body.supersede;
      if (!s || s.generation !== server.generation || s.version !== server.bufferVersion) throw recoveryPending();
    }
    server = { generation: body.generation, bufferVersion: body.bufferVersion, text: body.text };
    return { ...body, updatedAt: 'now', sizeBytes: body.text.length, diskHash: null } as Draft;
  };

  const make = (overrides: Partial<ConstructorParameters<typeof DraftPersister>[0]> = {}) =>
    new DraftPersister({
      projectId: 'p1',
      put,
      remove: async (draft) => {
        removed.push(draft);
        if (server && server.generation === draft.generation && server.bufferVersion <= draft.bufferVersion) server = null;
      },
      local,
      getGeneration: () => generation,
      ...overrides,
    });

  beforeEach(() => {
    local = createMemoryDraftStore();
    generation = 'new-tab';
    server = { generation: FOREIGN.generation, bufferVersion: FOREIGN.bufferVersion, text: 'A: unsaved work' };
    puts = [];
    removed = [];
  });

  it('never replaces another session\'s draft: keeps our text locally and marks the path', async () => {
    const onError = vi.fn();
    const onRecoveryPending = vi.fn();
    const persister = make({ onError, onRecoveryPending });
    const listener = vi.fn();
    persister.subscribe(listener);

    // "Later", then the user types in the same file.
    expect(await persister.write(snap(1, 'disk+x'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(server?.text).toBe('A: unsaved work');
    expect(persister.getRecoveryPendingPaths()).toEqual(['main.tex']);
    expect(persister.recoveryPending('main.tex')).toMatchObject({ generation: 'crashed-tab', bufferVersion: 5 });
    expect(onRecoveryPending).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect((await local.get('p1', 'main.tex', 'new-tab'))?.text).toBe('disk+x');

    // Further edits stay local (no more server attempts) and never overwrite the foreign draft.
    expect(await persister.write(snap(2, 'disk+xy'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(puts).toHaveLength(1);
    expect((await local.get('p1', 'main.tex', 'new-tab'))?.text).toBe('disk+xy');
    // flushLocal (reconnect) does not push pending paths either.
    expect(await persister.flushLocal()).toBe(0);
    expect(puts).toHaveLength(1);
    // Saving our buffer does not resolve the other session's draft …
    await persister.settled('main.tex', 2);
    expect(removed).toEqual([]);
    expect(server?.text).toBe('A: unsaved work');
    // … but nothing of ours waits any more; the next edit detects the pending draft again.
    expect(persister.getRecoveryPendingPaths()).toEqual([]);
    expect(await persister.write(snap(3, 'after save'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(server?.text).toBe('A: unsaved work');
    expect(persister.getRecoveryPendingPaths()).toEqual(['main.tex']);
  });

  it('Restore: the next write supersedes exactly the restored draft, then resumes normally', async () => {
    const persister = make();
    await persister.write(snap(1, 'disk+x'));
    // Restore (buffer version 7 after replaceContent): writes from v7 on name the foreign draft.
    persister.supersede('main.tex', { generation: 'crashed-tab', version: 5 }, 7);
    expect(persister.getRecoveryPendingPaths()).toEqual([]);
    // A snapshot taken before the restore must not carry the supersede.
    expect(await persister.write(snap(6, 'pre-restore'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(puts.at(-1)?.supersede).toBeUndefined();
    expect(await persister.write(snap(7, 'A: unsaved work'))).toBe(DRAFT_STORAGE.SERVER);
    expect(puts.at(-1)).toMatchObject({ generation: 'new-tab', bufferVersion: 7, supersede: { generation: 'crashed-tab', version: 5 } });
    expect(server).toEqual({ generation: 'new-tab', bufferVersion: 7, text: 'A: unsaved work' });
    expect(await persister.write(snap(8, 'A: unsaved work!'))).toBe(DRAFT_STORAGE.SERVER);
    expect(puts.at(-1)?.supersede).toBeUndefined();
    expect(await local.list('p1')).toEqual([]);
  });

  it('Restore with a stale reference (the other draft changed) asks again', async () => {
    const persister = make();
    persister.supersede('main.tex', { generation: 'crashed-tab', version: 4 }, 0);
    expect(await persister.write(snap(1, 'restored'))).toBe(DRAFT_STORAGE.LOCAL);
    expect(server?.text).toBe('A: unsaved work');
    expect(persister.getRecoveryPendingPaths()).toEqual(['main.tex']);
  });

  it('Discard: after the foreign draft is deleted, resume() re-sends the text kept locally', async () => {
    const persister = make();
    await persister.write(snap(1, 'disk+x'));
    await persister.write(snap(2, 'disk+xy'));
    server = null; // DELETE of the foreign draft succeeded
    await persister.resume('main.tex');
    expect(persister.getRecoveryPendingPaths()).toEqual([]);
    expect(puts.at(-1)).toMatchObject({ generation: 'new-tab', bufferVersion: 2, text: 'disk+xy' });
    expect(puts.at(-1)?.supersede).toBeUndefined();
    expect(server).toMatchObject({ generation: 'new-tab', text: 'disk+xy' });
    expect(await local.list('p1')).toEqual([]);
    expect(await persister.write(snap(3))).toBe(DRAFT_STORAGE.SERVER);
  });

  it('resume() keeps the local copy if the foreign draft is still there', async () => {
    const persister = make();
    await persister.write(snap(1, 'disk+x'));
    await persister.resume('main.tex'); // e.g. delete failed silently elsewhere
    expect(persister.getRecoveryPendingPaths()).toEqual(['main.tex']);
    expect((await local.get('p1', 'main.tex', 'new-tab'))?.text).toBe('disk+x');
  });

  it('a restored draft that ends up saved (or equal to disk) is resolved on the server', async () => {
    const persister = make();
    persister.supersede('main.tex', { generation: 'crashed-tab', version: 5 }, 3);
    await persister.settled('main.tex', 3);
    expect(removed).toEqual([{ path: 'main.tex', generation: 'crashed-tab', bufferVersion: 5 }]);
    expect(server).toBeNull();
  });

  it('supersedes its own earlier generation automatically (lease lost and re-acquired)', async () => {
    server = null;
    const onRecoveryPending = vi.fn();
    const persister = make({ onRecoveryPending });
    generation = 'gen-1';
    expect(await persister.write(snap(3, 'mine'))).toBe(DRAFT_STORAGE.SERVER);
    generation = 'gen-2';
    expect(await persister.write(snap(4, 'mine+'))).toBe(DRAFT_STORAGE.SERVER);
    expect(puts.at(-1)).toMatchObject({ generation: 'gen-2', supersede: { generation: 'gen-1', version: 3 } });
    expect(onRecoveryPending).not.toHaveBeenCalled();
    expect(server).toMatchObject({ generation: 'gen-2', text: 'mine+' });
  });
});

describe('IndexedDB draft store', () => {
  it('stores, lists per project and removes only up to a version', async () => {
    const store = createIndexedDbDraftStore(() => new IDBFactory());
    const draft = { projectId: 'p1', path: 'a.tex', text: 'hola', baseHash: null, eol: 'LF' as const, bom: false, generation: 'g', bufferVersion: 3, updatedAt: '2026-01-01T00:00:00Z' };
    expect(await store.put(draft)).toBe(true);
    expect(await store.put({ ...draft, projectId: 'p2' })).toBe(true);
    // An older version of the same generation never replaces a newer one.
    expect(await store.put({ ...draft, text: 'older', bufferVersion: 2 })).toBe(false);
    expect((await store.get('p1', 'a.tex'))?.text).toBe('hola');
    expect(await store.list('p1')).toHaveLength(1);
    await store.remove('p1', 'a.tex', 2); // stored version 3 > 2: kept
    expect(await store.get('p1', 'a.tex')).not.toBeNull();
    await store.remove('p1', 'a.tex', 3);
    expect(await store.get('p1', 'a.tex')).toBeNull();
  });

  it('keeps one copy per generation, so a later session never replaces an earlier one', async () => {
    const store = createIndexedDbDraftStore(() => new IDBFactory());
    const base = { projectId: 'p1', path: 'a.tex', baseHash: null, eol: 'LF' as const, bom: false };
    expect(await store.put({ ...base, text: 'A', generation: 'g1', bufferVersion: 9, updatedAt: '2026-01-01T00:00:00Z' })).toBe(true);
    expect(await store.put({ ...base, text: 'B', generation: 'g2', bufferVersion: 1, updatedAt: '2026-01-02T00:00:00Z' })).toBe(true);
    expect((await store.list('p1')).map((d) => d.text).sort()).toEqual(['A', 'B']);
    expect((await store.get('p1', 'a.tex'))?.text).toBe('B'); // newest when no generation is given
    expect((await store.get('p1', 'a.tex', 'g1'))?.text).toBe('A');
    await store.remove('p1', 'a.tex', undefined, 'g2');
    expect((await store.list('p1')).map((d) => d.text)).toEqual(['A']);
  });

  it('migrates v1 copies (one per path) to the per-generation store', async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('latexws-drafts', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('drafts', { keyPath: ['projectId', 'path'] });
        store.createIndex('projectId', 'projectId');
        store.put({ projectId: 'p1', path: 'old.tex', text: 'v1 copy', baseHash: null, eol: 'LF', bom: false, generation: 'g0', bufferVersion: 2, updatedAt: 'x' });
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    const store = createIndexedDbDraftStore(() => factory);
    expect((await store.get('p1', 'old.tex', 'g0'))?.text).toBe('v1 copy');
    expect(await store.put({ projectId: 'p1', path: 'old.tex', text: 'new', baseHash: null, eol: 'LF', bom: false, generation: 'g1', bufferVersion: 1, updatedAt: 'y' })).toBe(true);
    expect(await store.list('p1')).toHaveLength(2);
  });

  it('degrades to a no-op when IndexedDB is unavailable or throws', async () => {
    const missing = createIndexedDbDraftStore(() => undefined);
    expect(await missing.put({ projectId: 'p', path: 'a', text: '', baseHash: null, eol: 'LF', bom: false, generation: 'g', bufferVersion: 1, updatedAt: '' })).toBe(false);
    expect(await missing.list('p')).toEqual([]);
    const throwing = createIndexedDbDraftStore(() => {
      throw new Error('SecurityError');
    });
    expect(await throwing.get('p', 'a')).toBeNull();
    await expect(throwing.remove('p', 'a')).resolves.toBeUndefined();
  });
});
