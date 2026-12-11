import { isApiError } from '@latexws/api-client';
import type { Draft, DraftWriteRequest, Eol } from '@/lib/api-contract';
import type { LocalDraftStore } from './local-drafts';

/**
 * Persists unsaved buffers as recovery drafts (TRD §3, APP_FLOW §3/§8).
 *
 * - Debounced per path (~1 s after the last edit); the snapshot is taken when
 *   the timer fires, so only the latest text is sent.
 * - `bufferVersion` is monotonic per (path, generation): a version that is not
 *   newer than the last one accepted is never sent; `409 DRAFT_VERSION_STALE`
 *   means the server already has something newer and is dropped silently.
 * - Without a lease generation, or when the API is unreachable, the draft goes
 *   to IndexedDB (best effort) and is re-sent by `flushLocal()` on reconnect.
 * - Never writes the document itself: drafts are recovery data only.
 */

export interface DraftSnapshot {
  path: string;
  text: string;
  baseHash: string | null;
  eol: Eol;
  bom: boolean;
  bufferVersion: number;
}

export interface DraftPersisterOptions {
  projectId: string;
  put: (body: DraftWriteRequest) => Promise<Draft>;
  remove: (draft: { path: string; generation: string; bufferVersion: number }) => Promise<void>;
  local: LocalDraftStore;
  /** Current lease generation (null → not allowed to write server drafts). */
  getGeneration: () => string | null;
  debounceMs?: number;
  now?: () => Date;
  onError?: (path: string, code: string) => void;
}

export const DRAFT_STORAGE = { SERVER: 'server', LOCAL: 'local', SKIPPED: 'skipped', FAILED: 'failed' } as const;
export type DraftStorage = (typeof DRAFT_STORAGE)[keyof typeof DRAFT_STORAGE];

export class DraftPersister {
  private readonly options: Required<Omit<DraftPersisterOptions, 'onError'>> & Pick<DraftPersisterOptions, 'onError'>;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly providers = new Map<string, () => DraftSnapshot | null>();
  /** Highest version accepted (server or local) per `${generation}\0${path}`. */
  private readonly lastVersion = new Map<string, number>();
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Paths this instance wrote to the local fallback (older local drafts go through recovery instead). */
  private readonly localPaths = new Set<string>();
  private disposed = false;

  constructor(options: DraftPersisterOptions) {
    this.options = { debounceMs: 1000, now: () => new Date(), ...options };
  }

  /** Schedule a debounced write; `snapshot` is evaluated when the timer fires. */
  schedule(path: string, snapshot: () => DraftSnapshot | null): void {
    if (this.disposed) return;
    this.providers.set(path, snapshot);
    const existing = this.timers.get(path);
    if (existing) clearTimeout(existing);
    this.timers.set(
      path,
      setTimeout(() => {
        this.timers.delete(path);
        void this.flush(path);
      }, this.options.debounceMs),
    );
  }

  /** Cancels a pending write (e.g. the buffer was saved or became clean). */
  cancel(path: string): void {
    const timer = this.timers.get(path);
    if (timer) clearTimeout(timer);
    this.timers.delete(path);
    this.providers.delete(path);
  }

  pendingPaths(): string[] {
    return [...this.timers.keys()];
  }

  /** Writes now (all pending paths when `path` is omitted). */
  async flush(path?: string): Promise<void> {
    if (path === undefined) {
      await Promise.all([...this.providers.keys()].map((p) => this.flush(p)));
      return;
    }
    const timer = this.timers.get(path);
    if (timer) clearTimeout(timer);
    this.timers.delete(path);
    const provider = this.providers.get(path);
    this.providers.delete(path);
    const snapshot = provider?.();
    if (!snapshot) return;
    await this.serialize(path, () => this.write(snapshot));
  }

  /** Serialises writes per path so versions reach the server in order. */
  private serialize<T>(path: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(path) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.chains.set(
      path,
      next.catch(() => undefined),
    );
    return next;
  }

  private versionKey(generation: string, path: string) {
    return `${generation}\u0000${path}`;
  }

  /** Persist one snapshot. Exposed for tests; normal callers use schedule/flush. */
  async write(snapshot: DraftSnapshot): Promise<DraftStorage> {
    const generation = this.options.getGeneration();
    const localGeneration = generation ?? 'local';
    const key = this.versionKey(localGeneration, snapshot.path);
    const last = this.lastVersion.get(key);
    if (last !== undefined && snapshot.bufferVersion <= last) return DRAFT_STORAGE.SKIPPED;

    if (generation) {
      try {
        await this.options.put({
          path: snapshot.path,
          text: snapshot.text,
          baseHash: snapshot.baseHash,
          eol: snapshot.eol,
          bom: snapshot.bom,
          generation,
          bufferVersion: snapshot.bufferVersion,
        });
        this.lastVersion.set(key, snapshot.bufferVersion);
        // Server copy is authoritative now: drop the local fallback.
        await this.options.local.remove(this.options.projectId, snapshot.path, snapshot.bufferVersion);
        return DRAFT_STORAGE.SERVER;
      } catch (error) {
        if (isApiError(error) && error.code === 'DRAFT_VERSION_STALE') {
          this.lastVersion.set(key, snapshot.bufferVersion);
          return DRAFT_STORAGE.SKIPPED;
        }
        const transport = !isApiError(error) || error.status === 0 || error.retryable;
        if (!transport) this.options.onError?.(snapshot.path, isApiError(error) ? error.code : 'UNKNOWN');
        // Fall through to the local copy for transport errors and refusals alike:
        // the text must survive until the user decides.
      }
    }
    const stored = await this.options.local.put({
      projectId: this.options.projectId,
      path: snapshot.path,
      text: snapshot.text,
      baseHash: snapshot.baseHash,
      eol: snapshot.eol,
      bom: snapshot.bom,
      generation: localGeneration,
      bufferVersion: snapshot.bufferVersion,
      updatedAt: this.options.now().toISOString(),
    });
    if (stored) {
      this.lastVersion.set(this.versionKey(localGeneration, snapshot.path), snapshot.bufferVersion);
      this.localPaths.add(snapshot.path);
    }
    return stored ? DRAFT_STORAGE.LOCAL : DRAFT_STORAGE.FAILED;
  }

  /**
   * The buffer was saved to disk (or reverted) at `version`: cancel pending
   * writes and drop local copies up to that version. The server deletes its
   * own draft when the save carries the same generation/version.
   */
  async settled(path: string, version: number, options: { deleteServer?: boolean } = {}): Promise<void> {
    this.cancel(path);
    await this.serialize(path, async () => {
      await this.options.local.remove(this.options.projectId, path, version);
      this.localPaths.delete(path);
      const generation = this.options.getGeneration();
      if (options.deleteServer && generation) {
        await this.options.remove({ path, generation, bufferVersion: version }).catch(() => undefined);
      }
    });
  }

  /** Re-sends local drafts (offline edits) to the server once a lease generation exists. */
  async flushLocal(): Promise<number> {
    const generation = this.options.getGeneration();
    if (!generation) return 0;
    const drafts = (await this.options.local.list(this.options.projectId)).filter((d) => this.localPaths.has(d.path));
    let sent = 0;
    for (const draft of drafts) {
      const result = await this.serialize(draft.path, async () => {
        try {
          await this.options.put({
            path: draft.path,
            text: draft.text,
            baseHash: draft.baseHash,
            eol: draft.eol,
            bom: draft.bom,
            generation,
            bufferVersion: draft.bufferVersion,
          });
          this.lastVersion.set(this.versionKey(generation, draft.path), Math.max(draft.bufferVersion, this.lastVersion.get(this.versionKey(generation, draft.path)) ?? -1));
          await this.options.local.remove(this.options.projectId, draft.path, draft.bufferVersion);
          this.localPaths.delete(draft.path);
          return true;
        } catch (error) {
          if (isApiError(error) && error.code === 'DRAFT_VERSION_STALE') {
            await this.options.local.remove(this.options.projectId, draft.path, draft.bufferVersion);
          }
          return false;
        }
      });
      if (result) sent++;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
