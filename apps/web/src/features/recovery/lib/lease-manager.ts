import { isApiError } from '@latexws/api-client';
import type { Lease } from '@/lib/api-contract';
import type { LeaseApi } from '../api';

/**
 * Per-project editor lease (TRD §3): one tab edits, others are read-only.
 *
 * - `start()` acquires; `409 LEASE_HELD` → `held_elsewhere` (read-only, the
 *   UI offers a takeover with an explicit warning → `takeover()`).
 * - While held, renews every `heartbeatSeconds` (10 s) and whenever the set of
 *   dirty paths changes. `409 LEASE_LOST` → `lost` (another tab took over):
 *   read-only + banner; buffers are never discarded.
 * - Network failures keep the generation and retry on the next tick
 *   (`offline: true`); the server lets the same generation renew an expired
 *   lease if nobody else acquired it.
 * - `stop()` releases (best effort); `releaseOnUnload()` uses a keepalive fetch.
 */

export const LEASE_STATES = {
  IDLE: 'idle',
  ACQUIRING: 'acquiring',
  HELD: 'held',
  HELD_ELSEWHERE: 'held_elsewhere',
  LOST: 'lost',
  ERROR: 'error',
} as const;
export type LeaseState = (typeof LEASE_STATES)[keyof typeof LEASE_STATES];

export interface LeaseSnapshot {
  state: LeaseState;
  generation: string | null;
  /** Renewal failed for a transport reason; still believed held. */
  offline: boolean;
  errorCode: string | null;
}

export interface LeaseTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultTimers: LeaseTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface LeaseManagerOptions {
  api: LeaseApi;
  getDirtyPaths: () => string[];
  timers?: LeaseTimers;
  /** Retry delay after a failed renewal (ms). */
  retryMs?: number;
  /**
   * `LEASE_HELD` right after a reload is usually our own previous page whose
   * keepalive release has not landed yet: retry this many times (stays
   * `acquiring`) before reporting `held_elsewhere`.
   */
  heldRetries?: number;
  heldRetryMs?: number;
  /** While held elsewhere, poll `GET P/lease` and acquire once it is free (ms). */
  pollMs?: number;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\0') === [...b].sort().join('\0');

export class LeaseManager {
  private snapshot: LeaseSnapshot = { state: LEASE_STATES.IDLE, generation: null, offline: false, errorCode: null };
  private readonly listeners = new Set<() => void>();
  private readonly api: LeaseApi;
  private readonly getDirtyPaths: () => string[];
  private readonly timers: LeaseTimers;
  private readonly retryMs: number;
  private readonly maxHeldRetries: number;
  private readonly heldRetryMs: number;
  private readonly pollMs: number;
  private heldRetries = 0;
  private timer: unknown = null;
  private heartbeatMs = 10_000;
  private reportedDirty: string[] = [];
  private inFlight: Promise<void> | null = null;
  private stopped = true;
  private pendingStop: unknown = null;

  constructor(options: LeaseManagerOptions) {
    this.api = options.api;
    this.getDirtyPaths = options.getDirtyPaths;
    this.timers = options.timers ?? defaultTimers;
    this.retryMs = options.retryMs ?? 3_000;
    this.maxHeldRetries = options.heldRetries ?? 3;
    this.heldRetryMs = options.heldRetryMs ?? 800;
    this.pollMs = options.pollMs ?? 15_000;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LeaseSnapshot => this.snapshot;

  get generation(): string | null {
    return this.snapshot.state === LEASE_STATES.HELD ? this.snapshot.generation : null;
  }

  private set(patch: Partial<LeaseSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (
      next.state === this.snapshot.state &&
      next.generation === this.snapshot.generation &&
      next.offline === this.snapshot.offline &&
      next.errorCode === this.snapshot.errorCode
    )
      return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  start(): Promise<void> {
    if (this.pendingStop !== null) {
      // Remounted within the grace period (React StrictMode, fast re-render): keep the lease.
      this.timers.clearTimeout(this.pendingStop);
      this.pendingStop = null;
      if (!this.stopped) return this.inFlight ?? Promise.resolve();
    }
    if (!this.stopped && this.snapshot.state !== LEASE_STATES.IDLE) return Promise.resolve();
    this.stopped = false;
    return this.acquire(false);
  }

  /** Releases after a short grace period unless `start()` is called again meanwhile. */
  stopSoon(graceMs = 300): void {
    if (this.pendingStop !== null) return;
    this.pendingStop = this.timers.setTimeout(() => {
      this.pendingStop = null;
      void this.stop();
    }, graceMs);
  }

  /** Explicit takeover after the user confirmed the warning. */
  takeover(): Promise<void> {
    return this.acquire(true);
  }

  private async acquire(takeover: boolean): Promise<void> {
    this.stopped = false;
    this.clearTimer();
    this.set({ state: LEASE_STATES.ACQUIRING, errorCode: null });
    const dirtyPaths = this.getDirtyPaths();
    try {
      const lease = await this.api.acquire({ takeover, dirtyPaths });
      if (this.stopped) {
        void this.api.release(lease.generation).catch(() => undefined);
        return;
      }
      this.reportedDirty = dirtyPaths;
      this.onLease(lease);
    } catch (error) {
      if (this.stopped) return;
      if (isApiError(error) && error.status === 409 && error.code === 'LEASE_HELD') {
        if (!takeover && this.heldRetries < this.maxHeldRetries) {
          this.heldRetries += 1;
          this.schedule(() => void this.acquire(false), this.heldRetryMs);
          return;
        }
        this.heldRetries = 0;
        this.set({ state: LEASE_STATES.HELD_ELSEWHERE, generation: null, offline: false });
        this.schedule(() => void this.pollStatus(), this.pollMs);
      } else if (isApiError(error) && (error.status === 0 || error.retryable)) {
        // Offline at startup: retry; editing stays read-only until we hold the lease.
        this.set({ state: LEASE_STATES.ERROR, generation: null, offline: true, errorCode: isApiError(error) ? error.code : null });
        this.schedule(() => void this.acquire(takeover), this.retryMs);
      } else {
        this.set({ state: LEASE_STATES.ERROR, generation: null, offline: false, errorCode: isApiError(error) ? error.code : 'UNKNOWN' });
      }
    }
  }

  /** Held elsewhere: acquire as soon as the other tab's lease is gone (released or expired). */
  private async pollStatus(): Promise<void> {
    if (this.snapshot.state !== LEASE_STATES.HELD_ELSEWHERE) return;
    try {
      const status = await this.api.status();
      if (this.stopped || this.snapshot.state !== LEASE_STATES.HELD_ELSEWHERE) return;
      if (!status.active) {
        this.heldRetries = this.maxHeldRetries; // no grace retries: report immediately if it races
        await this.acquire(false);
        return;
      }
    } catch {
      /* keep polling */
    }
    if (this.snapshot.state === LEASE_STATES.HELD_ELSEWHERE) this.schedule(() => void this.pollStatus(), this.pollMs);
  }

  private onLease(lease: Lease): void {
    this.heldRetries = 0;
    this.heartbeatMs = Math.max(1, lease.heartbeatSeconds) * 1000;
    this.set({ state: LEASE_STATES.HELD, generation: lease.generation, offline: false, errorCode: null });
    this.schedule(() => void this.renew(), this.heartbeatMs);
  }

  /** Renew now (heartbeat or dirty set changed). Concurrent calls coalesce. */
  renew(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    const generation = this.snapshot.generation;
    if (this.snapshot.state !== LEASE_STATES.HELD || !generation) return Promise.resolve();
    this.clearTimer();
    const dirtyPaths = this.getDirtyPaths();
    this.inFlight = (async () => {
      try {
        const lease = await this.api.renew({ generation, dirtyPaths });
        if (this.stopped || this.snapshot.generation !== generation) return;
        this.reportedDirty = dirtyPaths;
        this.onLease(lease);
      } catch (error) {
        if (this.stopped) return;
        if (isApiError(error) && error.status === 409 && error.code === 'LEASE_LOST') {
          this.markLost();
        } else {
          this.set({ offline: true });
          this.schedule(() => void this.renew(), Math.min(this.retryMs, this.heartbeatMs));
        }
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  /** Report a new dirty set; renews immediately when it changed. */
  dirtyPathsChanged(): void {
    if (this.snapshot.state !== LEASE_STATES.HELD) return;
    if (sameSet(this.getDirtyPaths(), this.reportedDirty)) return;
    void this.renew();
  }

  /** `lease.changed` event from the events stream (faster than waiting for the next heartbeat). */
  handleLeaseEvent(data: { change?: unknown; generation?: unknown; active?: unknown }): void {
    const ours = this.snapshot.generation;
    const generation = typeof data.generation === 'string' ? data.generation : null;
    if (this.snapshot.state === LEASE_STATES.HELD && generation && generation !== ours && data.active === true) {
      this.markLost();
    } else if (this.snapshot.state === LEASE_STATES.HELD_ELSEWHERE && data.change === 'released') {
      // The other tab let go: try to acquire normally (no takeover).
      void this.acquire(false);
    }
  }

  private markLost(): void {
    this.clearTimer();
    this.set({ state: LEASE_STATES.LOST, generation: null, offline: false, errorCode: 'LEASE_LOST' });
  }

  async stop(): Promise<void> {
    if (this.pendingStop !== null) this.timers.clearTimeout(this.pendingStop);
    this.pendingStop = null;
    this.stopped = true;
    this.clearTimer();
    const generation = this.snapshot.state === LEASE_STATES.HELD ? this.snapshot.generation : null;
    this.set({ state: LEASE_STATES.IDLE, generation: null, offline: false });
    if (generation) await this.api.release(generation).catch(() => undefined);
  }

  /** `pagehide`: keepalive DELETE (the lease would otherwise expire after its TTL). */
  releaseOnUnload(): void {
    const generation = this.snapshot.state === LEASE_STATES.HELD ? this.snapshot.generation : null;
    if (generation) this.api.releaseOnUnload(generation);
  }

  private schedule(fn: () => void, ms: number): void {
    this.clearTimer();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      if (!this.stopped) fn();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }
}
