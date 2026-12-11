import type { LogChunk } from '@/lib/api-contract';

/**
 * Incremental build log (TRD §5: "incremental logs sequenced with offset and
 * truncation; do not depend on a WS to rebuild them").
 *
 * `applyChunk` is the pure reducer: a chunk is appended only when it starts
 * exactly at the byte offset we asked for, so duplicates (a poll and an event
 * racing) and out-of-order responses can never corrupt the text.
 * `LogFollower` drives it: it fetches from `nextOffset` until it catches up
 * with `size`, and stops for good once the server reports `eof`.
 */

export interface LogState {
  buildId: string;
  text: string;
  /** Byte offset of the next request. */
  nextOffset: number;
  /** Bytes the server had available at the last response. */
  size: number;
  eof: boolean;
  truncated: boolean;
  /** At least one response has been applied. */
  loaded: boolean;
  error: unknown;
}

export function initialLogState(buildId: string): LogState {
  return { buildId, text: '', nextOffset: 0, size: 0, eof: false, truncated: false, loaded: false, error: null };
}

export function applyChunk(state: LogState, chunk: LogChunk): LogState {
  if (chunk.buildId !== state.buildId) return state;
  if (chunk.offset !== state.nextOffset) return state;
  if (chunk.nextOffset < state.nextOffset) return state;
  return {
    ...state,
    text: chunk.text ? state.text + chunk.text : state.text,
    nextOffset: chunk.nextOffset,
    size: Math.max(chunk.size, chunk.nextOffset),
    eof: chunk.eof,
    truncated: state.truncated || chunk.truncated,
    loaded: true,
    error: null,
  };
}

/** More bytes are known to exist beyond what we have. */
export const hasMore = (state: LogState): boolean => !state.eof && state.nextOffset < state.size;

export type FetchLogChunk = (buildId: string, offset: number, signal: AbortSignal) => Promise<LogChunk>;

/** Safety net against a server that keeps answering with empty chunks. */
const MAX_REQUESTS_PER_DRAIN = 64;

export class LogFollower {
  private state: LogState;
  private readonly fetchChunk: FetchLogChunk;
  private readonly listeners = new Set<() => void>();
  /** Null while stopped: pokes are ignored and in-flight requests were aborted. */
  private controller: AbortController | null = new AbortController();
  private running: Promise<void> | null = null;
  private again = false;

  constructor(buildId: string, fetchChunk: FetchLogChunk) {
    this.state = initialLogState(buildId);
    this.fetchChunk = fetchChunk;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LogState => this.state;

  /** Something may have been appended (event, poll, mount). Coalesces concurrent calls. */
  poke(): Promise<void> {
    const controller = this.controller;
    if (this.state.eof || !controller) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const run: Promise<void> = this.drain(controller.signal).finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  /** Re-enables fetching after `stop()` (StrictMode remounts reuse the same follower). */
  start(): void {
    this.controller ??= new AbortController();
  }

  /** Aborts any request in flight; the text received so far is kept. */
  stop(): void {
    this.controller?.abort();
    this.controller = null;
    this.running = null;
  }

  private set(next: LogState): void {
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private async drain(signal: AbortSignal): Promise<void> {
    let requests = 0;
    do {
      this.again = false;
      for (;;) {
        if (signal.aborted || this.state.eof || requests >= MAX_REQUESTS_PER_DRAIN) return;
        requests += 1;
        let chunk: LogChunk;
        try {
          chunk = await this.fetchChunk(this.state.buildId, this.state.nextOffset, signal);
        } catch (error) {
          if (!signal.aborted) this.set({ ...this.state, error });
          return;
        }
        if (signal.aborted) return;
        const before = this.state.nextOffset;
        this.set(applyChunk(this.state, chunk));
        // Caught up (or the server made no progress): wait for the next poke.
        if (this.state.nextOffset === before || !hasMore(this.state)) break;
      }
    } while (this.again && !this.state.eof);
  }
}
