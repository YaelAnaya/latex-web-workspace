import { isApiError, type ApiError } from '@latexws/api-client';
import type { Draft, DraftWriteRequest, Eol } from '@/lib/api-contract';
import type { LocalDraftStore } from './local-drafts';

/**
 * Persists unsaved buffers as recovery drafts (TRD §3, APP_FLOW §3/§8, FR-12).
 *
 * - Debounced per path (~1 s after the last edit) with a maximum wait (1 s
 *   after the first unsaved edit): continuous typing is still written about
 *   once per second, so a crash loses at most ~1 s of typing plus one write
 *   (NFR-04, loss target ≤ 2 s; docs/PERFORMANCE.md). The snapshot is taken
 *   when the timer fires, so only the latest text is sent.
 * - `bufferVersion` is monotonic per (path, generation): a version that is not
 *   newer than the last one accepted is never sent; `409 DRAFT_VERSION_STALE`
 *   means the server already has something newer and is dropped silently.
 * - Without a lease generation, or when the API is unreachable, the draft goes
 *   to IndexedDB (best effort) and is re-sent by `flushLocal()` on reconnect.
 * - `409 DRAFT_RECOVERY_PENDING`: the server holds a draft of another editor
 *   generation (a crashed or taken-over tab) for that path. It is never
 *   replaced silently: the path becomes "recovery pending", our text stays in
 *   IndexedDB, and the UI asks the user to resolve the other draft. Restore →
 *   `supersede()` (the next write names that exact draft); Discard → delete it,
 *   then `resume()`. A draft written by one of *our own* earlier generations
 *   (lease lost and re-acquired) is superseded automatically: the buffer
 *   already contains it.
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

/** The other generation's draft that blocks our writes for a path. */
export interface PendingRecovery {
  path: string;
  generation: string;
  bufferVersion: number;
  updatedAt: string | null;
  baseHash: string | null;
}

/** Identifies the exact foreign draft a write replaces (`DraftWriteRequest.supersede`). */
export interface SupersedeRef {
  generation: string;
  version: number;
}

export interface DraftPersisterOptions {
  projectId: string;
  put: (body: DraftWriteRequest) => Promise<Draft>;
  remove: (draft: { path: string; generation: string; bufferVersion: number }) => Promise<void>;
  local: LocalDraftStore;
  /** Current lease generation (null → not allowed to write server drafts). */
  getGeneration: () => string | null;
  debounceMs?: number;
  /** Longest delay between the first pending edit of a path and its write (≥ debounceMs disables it). */
  maxWaitMs?: number;
  now?: () => Date;
  onError?: (path: string, code: string) => void;
  /** A path became recovery pending (another session's draft must be resolved first). */
  onRecoveryPending?: (pending: PendingRecovery) => void;
}

export const DRAFT_STORAGE = { SERVER: 'server', LOCAL: 'local', SKIPPED: 'skipped', FAILED: 'failed' } as const;
export type DraftStorage = (typeof DRAFT_STORAGE)[keyof typeof DRAFT_STORAGE];

/** Generation recorded for local copies written without a lease. */
export const LOCAL_GENERATION = 'local';

const SEND = { SENT: 'sent', STALE: 'stale', PENDING: 'pending', FAILED: 'failed' } as const;
type SendOutcome = (typeof SEND)[keyof typeof SEND];

const EMPTY: readonly string[] = Object.freeze([]);

/** Reads `pendingDraft` from a `DRAFT_RECOVERY_PENDING` problem. */
export function pendingFromError(path: string, error: ApiError): PendingRecovery | null {
  const raw = error.extensions.pendingDraft;
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.generation !== 'string' || typeof r.bufferVersion !== 'number') return null;
  return {
    path: typeof r.path === 'string' ? r.path : path,
    generation: r.generation,
    bufferVersion: r.bufferVersion,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
    baseHash: typeof r.baseHash === 'string' ? r.baseHash : null,
  };
}

export class DraftPersister {
  private readonly options: Required<Omit<DraftPersisterOptions, 'onError' | 'onRecoveryPending'>> &
    Pick<DraftPersisterOptions, 'onError' | 'onRecoveryPending'>;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** When the oldest edit not yet handed to a write was scheduled, per path (max-wait bound). */
  private readonly firstPending = new Map<string, number>();
  private readonly providers = new Map<string, () => DraftSnapshot | null>();
  /** Highest version accepted (server or local) per `${generation}\0${path}`. */
  private readonly lastVersion = new Map<string, number>();
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Generations this instance wrote local copies under, per path (older local drafts go through recovery instead). */
  private readonly localCopies = new Map<string, Set<string>>();
  /** Lease generations this instance wrote server drafts with. */
  private readonly ownGenerations = new Set<string>();
  /** Paths blocked by another session's draft, until the user resolves it. */
  private readonly pending = new Map<string, PendingRecovery>();
  /** Latest snapshot kept locally while a path is pending (re-sent by `resume`). */
  private readonly pendingSnapshots = new Map<string, DraftSnapshot>();
  /** Restored foreign drafts: writes from `fromVersion` on replace exactly this draft. */
  private readonly supersedes = new Map<string, SupersedeRef & { fromVersion: number }>();
  private readonly listeners = new Set<() => void>();
  private pendingList: readonly string[] = EMPTY;
  private disposed = false;

  constructor(options: DraftPersisterOptions) {
    this.options = { debounceMs: 1000, maxWaitMs: 1000, now: () => new Date(), ...options };
  }

  /* ---------- recovery-pending state (useSyncExternalStore) ---------- */

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Paths whose drafts are blocked by another session's draft (stable reference). */
  getRecoveryPendingPaths = (): readonly string[] => this.pendingList;

  recoveryPending(path: string): PendingRecovery | null {
    return this.pending.get(path) ?? null;
  }

  /** Generations whose server drafts belong to this editor instance (not recoverable "foreign" drafts). */
  generations(): ReadonlySet<string> {
    return this.ownGenerations;
  }

  private changedPending(): void {
    this.pendingList = this.pending.size === 0 ? EMPTY : Object.freeze([...this.pending.keys()].sort());
    for (const listener of [...this.listeners]) listener();
  }

  private markPending(info: PendingRecovery): void {
    const previous = this.pending.get(info.path);
    this.pending.set(info.path, info);
    if (!previous || previous.generation !== info.generation || previous.bufferVersion !== info.bufferVersion) {
      this.changedPending();
      this.options.onRecoveryPending?.(info);
    }
  }

  /**
   * The user restored the other session's draft into the buffer: from
   * `fromVersion` on, writes replace exactly that draft (`supersede`).
   */
  supersede(path: string, ref: SupersedeRef, fromVersion: number): void {
    this.supersedes.set(path, { ...ref, fromVersion });
    if (this.pending.delete(path)) this.changedPending();
    this.pendingSnapshots.delete(path);
  }

  /**
   * The other session's draft was discarded (deleted on the server): writes
   * resume, starting with the text kept locally while the path was pending.
   */
  async resume(path: string): Promise<void> {
    const snapshot = this.pendingSnapshots.get(path);
    this.pendingSnapshots.delete(path);
    if (this.pending.delete(path)) this.changedPending();
    const generation = this.options.getGeneration();
    if (!snapshot || !generation) return;
    await this.serialize(path, async () => {
      const outcome = await this.send(generation, snapshot);
      if (outcome === SEND.SENT) await this.dropOwnLocal(path, snapshot.bufferVersion);
    });
  }

  /* ---------- scheduling ---------- */

  /** Schedule a debounced write; `snapshot` is evaluated when the timer fires. */
  schedule(path: string, snapshot: () => DraftSnapshot | null): void {
    if (this.disposed) return;
    this.providers.set(path, snapshot);
    const existing = this.timers.get(path);
    if (existing) clearTimeout(existing);
    const now = this.options.now().getTime();
    const first = this.firstPending.get(path) ?? now;
    this.firstPending.set(path, first);
    const delay = Math.max(0, Math.min(this.options.debounceMs, first + this.options.maxWaitMs - now));
    this.timers.set(
      path,
      setTimeout(() => {
        this.timers.delete(path);
        void this.flush(path);
      }, delay),
    );
  }

  /** Cancels a pending write (e.g. the buffer was saved or became clean). */
  cancel(path: string): void {
    const timer = this.timers.get(path);
    if (timer) clearTimeout(timer);
    this.timers.delete(path);
    this.firstPending.delete(path);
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
    this.firstPending.delete(path);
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

  /** One server PUT, with `supersede` when the user restored the foreign draft. */
  private async send(generation: string, snapshot: DraftSnapshot, retried = false): Promise<SendOutcome> {
    const { path } = snapshot;
    const token = this.supersedes.get(path);
    const supersede = token && snapshot.bufferVersion >= token.fromVersion ? { generation: token.generation, version: token.version } : null;
    try {
      await this.options.put({
        path,
        text: snapshot.text,
        baseHash: snapshot.baseHash,
        eol: snapshot.eol,
        bom: snapshot.bom,
        generation,
        bufferVersion: snapshot.bufferVersion,
        ...(supersede ? { supersede } : {}),
      });
      if (supersede) this.supersedes.delete(path);
      this.ownGenerations.add(generation);
      const key = this.versionKey(generation, path);
      this.lastVersion.set(key, Math.max(snapshot.bufferVersion, this.lastVersion.get(key) ?? -1));
      return SEND.SENT;
    } catch (error) {
      if (isApiError(error) && error.code === 'DRAFT_VERSION_STALE') {
        this.ownGenerations.add(generation);
        return SEND.STALE;
      }
      if (isApiError(error) && error.code === 'DRAFT_RECOVERY_PENDING') {
        if (supersede) this.supersedes.delete(path); // that draft changed meanwhile: ask again
        const info = pendingFromError(path, error) ?? { path, generation: '', bufferVersion: -1, updatedAt: null, baseHash: null };
        if (token && !supersede && token.generation === info.generation && token.version === info.bufferVersion) {
          // A snapshot older than the restore: it is kept locally; the restored text supersedes next.
          return SEND.FAILED;
        }
        const ours = this.lastVersion.get(this.versionKey(info.generation, path));
        if (!retried && info.generation !== generation && ours !== undefined && info.bufferVersion <= ours && this.ownGenerations.has(info.generation)) {
          // Our own earlier generation (lease re-acquired): the buffer already contains it.
          this.supersedes.set(path, { generation: info.generation, version: info.bufferVersion, fromVersion: 0 });
          return this.send(generation, snapshot, true);
        }
        this.markPending(info);
        return SEND.PENDING;
      }
      const transport = !isApiError(error) || error.status === 0 || error.retryable;
      if (!transport) this.options.onError?.(path, isApiError(error) ? error.code : 'UNKNOWN');
      return SEND.FAILED;
    }
  }

  private async storeLocal(generation: string, snapshot: DraftSnapshot): Promise<boolean> {
    const stored = await this.options.local.put({
      projectId: this.options.projectId,
      path: snapshot.path,
      text: snapshot.text,
      baseHash: snapshot.baseHash,
      eol: snapshot.eol,
      bom: snapshot.bom,
      generation,
      bufferVersion: snapshot.bufferVersion,
      updatedAt: this.options.now().toISOString(),
    });
    if (stored) {
      const key = this.versionKey(generation, snapshot.path);
      this.lastVersion.set(key, Math.max(snapshot.bufferVersion, this.lastVersion.get(key) ?? -1));
      let gens = this.localCopies.get(snapshot.path);
      if (!gens) this.localCopies.set(snapshot.path, (gens = new Set()));
      gens.add(generation);
    }
    return stored;
  }

  /** Drops the local copies this instance wrote for `path`, up to `version`. */
  private async dropOwnLocal(path: string, version: number): Promise<void> {
    const gens = this.localCopies.get(path);
    if (!gens) return;
    for (const generation of gens) await this.options.local.remove(this.options.projectId, path, version, generation);
  }

  /** Persist one snapshot. Exposed for tests; normal callers use schedule/flush. */
  async write(snapshot: DraftSnapshot): Promise<DraftStorage> {
    const generation = this.options.getGeneration();
    const localGeneration = generation ?? LOCAL_GENERATION;
    const key = this.versionKey(localGeneration, snapshot.path);
    const last = this.lastVersion.get(key);
    if (last !== undefined && snapshot.bufferVersion <= last) return DRAFT_STORAGE.SKIPPED;

    if (generation && !this.pending.has(snapshot.path)) {
      const outcome = await this.send(generation, snapshot);
      if (outcome === SEND.SENT) {
        // Server copy is authoritative now: drop our local fallback copies.
        await this.dropOwnLocal(snapshot.path, snapshot.bufferVersion);
        return DRAFT_STORAGE.SERVER;
      }
      if (outcome === SEND.STALE) {
        this.lastVersion.set(key, snapshot.bufferVersion);
        return DRAFT_STORAGE.SKIPPED;
      }
      // PENDING / FAILED: fall through to the local copy, the text must survive
      // until the user decides.
    }
    if (this.pending.has(snapshot.path)) this.pendingSnapshots.set(snapshot.path, snapshot);
    const stored = await this.storeLocal(localGeneration, snapshot);
    return stored ? DRAFT_STORAGE.LOCAL : DRAFT_STORAGE.FAILED;
  }

  /**
   * The buffer was saved to disk (or reverted) at `version`: cancel pending
   * writes and drop our local copies up to that version. The server deletes its
   * own draft when the save carries the same generation/version. A restored
   * foreign draft that never reached the server as ours is resolved too.
   */
  async settled(path: string, version: number, options: { deleteServer?: boolean } = {}): Promise<void> {
    this.cancel(path);
    await this.serialize(path, async () => {
      await this.dropOwnLocal(path, version);
      const snapshot = this.pendingSnapshots.get(path);
      if (snapshot && snapshot.bufferVersion <= version) {
        // Our edits are on disk (or discarded): nothing of ours waits any more. The other
        // session's draft stays listed for recovery; a later edit detects it again.
        this.pendingSnapshots.delete(path);
        if (this.pending.delete(path)) this.changedPending();
      }
      const token = this.supersedes.get(path);
      if (token) {
        this.supersedes.delete(path);
        await this.options.remove({ path, generation: token.generation, bufferVersion: token.version }).catch(() => undefined);
      }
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
    const newest = new Map<string, DraftSnapshot>();
    for (const draft of await this.options.local.list(this.options.projectId)) {
      if (!this.localCopies.get(draft.path)?.has(draft.generation) || this.pending.has(draft.path)) continue;
      const current = newest.get(draft.path);
      if (!current || draft.bufferVersion > current.bufferVersion) newest.set(draft.path, draft);
    }
    let sent = 0;
    for (const draft of newest.values()) {
      const result = await this.serialize(draft.path, async () => {
        const outcome = await this.send(generation, draft);
        if (outcome === SEND.SENT || outcome === SEND.STALE) {
          await this.dropOwnLocal(draft.path, draft.bufferVersion);
        }
        if (outcome === SEND.PENDING) this.pendingSnapshots.set(draft.path, draft);
        return outcome === SEND.SENT;
      });
      if (result) sent++;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.firstPending.clear();
  }
}
