import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import { projectPath } from '@/lib/api';

/**
 * Project event stream (`WS /api/v1/projects/{id}/events`, TRD §3).
 *
 * One connection per project, shared by every subscriber through a
 * ref-counted registry. The manager:
 * - sends `subscribe` on the first connection and `resume {epoch, lastSeq}`
 *   on reconnects, so the server can replay missed envelopes;
 * - treats `resync_required`, an epoch change or a sequence gap as "state may
 *   be lost" and notifies resync listeners (callers refetch over REST);
 * - reconnects with exponential backoff + jitter, except after auth/permission
 *   close codes (1008 policy/4403/4404), which are terminal;
 * - reconnects when nothing (not even a heartbeat) arrives for `idleTimeoutMs`.
 *
 * React reads connection state through `useSyncExternalStore`
 * (`useEventsConnection`) and subscribes to envelopes with
 * `useProjectEvents(projectId, types, handler)`.
 */

export const EVENT_TYPES = {
  DOCUMENT_CHANGED: 'document.changed',
  FILE_CREATED: 'file.created',
  FILE_DELETED: 'file.deleted',
  FILE_RENAMED: 'file.renamed',
  BUILD_STATUS: 'build.status',
  BUILD_LOG_AVAILABLE: 'build.log_available',
  ARTIFACT_READY: 'artifact.ready',
  DIAGNOSTICS_UPDATED: 'diagnostics.updated',
  LSP_STATUS: 'lsp.status',
  PROPOSAL_CHANGED: 'proposal.changed',
  LEASE_CHANGED: 'lease.changed',
  GIT_CHANGED: 'git.changed',
  PROJECT_CHANGED: 'project.changed',
} as const;
export type ProjectEventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

export interface EventEnvelope<TData = Record<string, unknown>> {
  schemaVersion: number;
  epoch: string;
  seq: number;
  projectId: string;
  type: ProjectEventType;
  data: TData;
}

/** `document.changed` payload. `origin` identifies the writer (e.g. `web`, `cli`, `mcp`, `watcher`). */
export interface DocumentChangedData {
  path: string;
  diskHash: string | null;
  origin?: string;
  /** Present when the write came from a browser save carrying (generation, version). */
  generation?: string | null;
  version?: number | null;
}

export const CONNECTION_STATES = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  OPEN: 'open',
  RECONNECTING: 'reconnecting',
  /** Terminal: 1008 / 4403 / 4404. */
  CLOSED: 'closed',
} as const;
export type ConnectionState = (typeof CONNECTION_STATES)[keyof typeof CONNECTION_STATES];

export interface EventsConnectionSnapshot {
  state: ConnectionState;
  /** Close code that made the connection terminal (1008, 4403, 4404). */
  closeCode: number | null;
  epoch: string | null;
  lastSeq: number;
  attempt: number;
}

export const RESYNC_REASONS = {
  SERVER: 'resync_required',
  EPOCH: 'epoch_changed',
  GAP: 'sequence_gap',
} as const;
export type ResyncReason = (typeof RESYNC_REASONS)[keyof typeof RESYNC_REASONS];

export const CLOSE_CODES = { ORIGIN_REJECTED: 1008, FORBIDDEN: 4403, NOT_FOUND: 4404, PROTOCOL: 4400 } as const;
const TERMINAL_CLOSE_CODES = new Set<number>([CLOSE_CODES.ORIGIN_REJECTED, CLOSE_CODES.FORBIDDEN, CLOSE_CODES.NOT_FOUND]);

/** Minimal WebSocket surface (lets tests inject a fake). */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface EventsManagerOptions {
  projectId: string;
  url?: string;
  socketFactory?: SocketFactory;
  /** Base backoff delay (ms). Delay = min(max, base·2^attempt) · (0.5 + random/2). */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Reconnect when no frame arrives for this long (server heartbeat ≈ 15 s). */
  idleTimeoutMs?: number;
  random?: () => number;
}

export type EnvelopeHandler = (event: EventEnvelope) => void;
export type ResyncHandler = (reason: ResyncReason) => void;

export function websocketUrl(path: string, location: Pick<Location, 'protocol' | 'host'> = window.location): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export class ProjectEventsManager {
  private readonly options: Required<Omit<EventsManagerOptions, 'url'>> & { url: string };
  private socket: SocketLike | null = null;
  private snapshot: EventsConnectionSnapshot = { state: CONNECTION_STATES.IDLE, closeCode: null, epoch: null, lastSeq: 0, attempt: 0 };
  private readonly stateListeners = new Set<() => void>();
  private readonly handlers = new Set<{ types: ReadonlySet<string> | null; handler: EnvelopeHandler }>();
  private readonly resyncHandlers = new Set<ResyncHandler>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  /** Epoch seen on the last successful (re)subscription, to detect server restarts. */
  private knownEpoch: string | null = null;

  constructor(options: EventsManagerOptions) {
    this.options = {
      projectId: options.projectId,
      url: options.url ?? websocketUrl(projectPath(options.projectId, '/events')),
      socketFactory: options.socketFactory ?? ((url) => new WebSocket(url)),
      baseDelayMs: options.baseDelayMs ?? 500,
      maxDelayMs: options.maxDelayMs ?? 30_000,
      idleTimeoutMs: options.idleTimeoutMs ?? 45_000,
      random: options.random ?? Math.random,
    };
  }

  /* ---------- external store ---------- */

  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  getSnapshot = (): EventsConnectionSnapshot => this.snapshot;

  private setSnapshot(patch: Partial<EventsConnectionSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    const changed = (Object.keys(next) as (keyof EventsConnectionSnapshot)[]).some((k) => next[k] !== this.snapshot[k]);
    if (!changed) return;
    this.snapshot = next;
    for (const listener of this.stateListeners) listener();
  }

  /* ---------- subscriptions ---------- */

  /** `types: null` receives every envelope. */
  on(types: readonly ProjectEventType[] | null, handler: EnvelopeHandler): () => void {
    const entry = { types: types ? new Set<string>(types) : null, handler };
    this.handlers.add(entry);
    return () => this.handlers.delete(entry);
  }

  onResync(handler: ResyncHandler): () => void {
    this.resyncHandlers.add(handler);
    return () => this.resyncHandlers.delete(handler);
  }

  /* ---------- lifecycle ---------- */

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      try {
        socket.close(1000, 'client stop');
      } catch {
        /* already closed */
      }
    }
    this.setSnapshot({ state: CONNECTION_STATES.IDLE });
  }

  /** Forces a reconnect now (e.g. browser came back online). */
  reconnectNow(): void {
    if (this.stopped || this.snapshot.state === CONNECTION_STATES.CLOSED) return;
    if (this.snapshot.state === CONNECTION_STATES.OPEN) return;
    this.clearTimers();
    this.dropSocket();
    this.connect();
  }

  private connect(): void {
    this.setSnapshot({
      state: this.snapshot.attempt === 0 && this.snapshot.epoch === null ? CONNECTION_STATES.CONNECTING : CONNECTION_STATES.RECONNECTING,
      closeCode: null,
    });
    let socket: SocketLike;
    try {
      socket = this.options.socketFactory(this.options.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      const { epoch, lastSeq } = this.snapshot;
      socket.send(JSON.stringify(epoch ? { type: 'resume', epoch, lastSeq } : { type: 'subscribe' }));
      this.armIdle();
    };
    socket.onmessage = (event) => this.handleFrame(event.data);
    socket.onerror = () => {
      /* onclose follows */
    };
    socket.onclose = (event) => this.handleClose(event.code);
  }

  private handleClose(code: number): void {
    this.socket = null;
    this.clearTimers();
    if (this.stopped) return;
    if (TERMINAL_CLOSE_CODES.has(code)) {
      this.setSnapshot({ state: CONNECTION_STATES.CLOSED, closeCode: code });
      return;
    }
    if (code === CLOSE_CODES.PROTOCOL) {
      // Our resume was rejected as malformed: start over with a fresh subscribe.
      this.setSnapshot({ epoch: null, lastSeq: 0 });
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const attempt = this.snapshot.attempt;
    const exp = Math.min(this.options.maxDelayMs, this.options.baseDelayMs * 2 ** attempt);
    const delay = Math.round(exp * (0.5 + this.options.random() / 2));
    this.setSnapshot({ state: CONNECTION_STATES.RECONNECTING, attempt: attempt + 1 });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      // Silent connection (proxy dropped it): resume on a new socket.
      this.dropSocket();
      this.scheduleReconnect();
    }, this.options.idleTimeoutMs);
  }

  private dropSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    try {
      socket.close(4000, 'idle');
    } catch {
      /* ignore */
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.reconnectTimer = null;
    this.idleTimer = null;
  }

  private resync(reason: ResyncReason): void {
    for (const handler of [...this.resyncHandlers]) {
      try {
        handler(reason);
      } catch (error) {
        console.error('events: resync handler failed', error);
      }
    }
  }

  private handleFrame(raw: unknown): void {
    this.armIdle();
    let message: unknown;
    try {
      message = typeof raw === 'string' ? JSON.parse(raw) : null;
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'subscribed': {
        const epoch = String(message.epoch);
        const seq = Number(message.seq);
        const restarted = this.knownEpoch !== null && this.knownEpoch !== epoch;
        const resumed = this.snapshot.epoch !== null;
        this.knownEpoch = epoch;
        // A fresh subscribe (no resume) after we had state also means a possible gap.
        this.setSnapshot({ state: CONNECTION_STATES.OPEN, attempt: 0, epoch, lastSeq: resumed && !restarted ? this.snapshot.lastSeq : seq });
        if (restarted) this.resync(RESYNC_REASONS.EPOCH);
        return;
      }
      case 'resync_required': {
        const epoch = String(message.epoch);
        this.knownEpoch = epoch;
        this.setSnapshot({ state: CONNECTION_STATES.OPEN, attempt: 0, epoch, lastSeq: Number(message.seq) });
        this.resync(RESYNC_REASONS.SERVER);
        return;
      }
      case 'heartbeat':
      case 'pong':
        return;
      case 'error':
        // The server closes right after; handleClose decides what to do.
        return;
      default:
        break;
    }
    if (typeof message.seq !== 'number' || typeof message.epoch !== 'string' || !isRecord(message.data)) return;
    const envelope = message as unknown as EventEnvelope;
    if (envelope.epoch !== this.snapshot.epoch) {
      // Epoch moved under us mid-stream: adopt it and resync.
      this.knownEpoch = envelope.epoch;
      this.setSnapshot({ epoch: envelope.epoch, lastSeq: envelope.seq });
      this.resync(RESYNC_REASONS.EPOCH);
    } else if (envelope.seq <= this.snapshot.lastSeq) {
      return; // duplicate (replay overlap)
    } else if (envelope.seq > this.snapshot.lastSeq + 1 && this.snapshot.lastSeq > 0) {
      this.setSnapshot({ lastSeq: envelope.seq });
      this.resync(RESYNC_REASONS.GAP);
    } else {
      this.setSnapshot({ lastSeq: envelope.seq });
    }
    for (const entry of [...this.handlers]) {
      if (entry.types && !entry.types.has(envelope.type)) continue;
      try {
        entry.handler(envelope);
      } catch (error) {
        console.error('events: handler failed', envelope.type, error);
      }
    }
  }
}

/* ---------- registry (one manager per project, ref-counted) ---------- */

interface RegistryEntry {
  manager: ProjectEventsManager;
  refs: number;
  stopTimer: ReturnType<typeof setTimeout> | null;
}

const registry = new Map<string, RegistryEntry>();
let managerFactory: (projectId: string) => ProjectEventsManager = (projectId) => new ProjectEventsManager({ projectId });

/** Test seam: replace how managers are created (call with no argument to restore). */
export function setEventsManagerFactory(factory?: (projectId: string) => ProjectEventsManager): void {
  for (const entry of registry.values()) entry.manager.stop();
  registry.clear();
  managerFactory = factory ?? ((projectId) => new ProjectEventsManager({ projectId }));
}

/** Returns the (lazily created, not yet started) manager for a project. */
export function getEventsManager(projectId: string): ProjectEventsManager {
  let entry = registry.get(projectId);
  if (!entry) {
    entry = { manager: managerFactory(projectId), refs: 0, stopTimer: null };
    registry.set(projectId, entry);
  }
  return entry.manager;
}

/** Keeps the connection alive while retained. Release is deferred so StrictMode remounts reuse the socket. */
export function retainEventsManager(projectId: string): () => void {
  const manager = getEventsManager(projectId);
  const entry = registry.get(projectId)!;
  entry.refs += 1;
  if (entry.stopTimer) {
    clearTimeout(entry.stopTimer);
    entry.stopTimer = null;
  }
  manager.start();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    entry.stopTimer = setTimeout(() => {
      if (entry.refs > 0) return;
      manager.stop();
      if (registry.get(projectId) === entry) registry.delete(projectId);
    }, 1000);
  };
}

/* ---------- React bindings ---------- */

const IDLE_SNAPSHOT: EventsConnectionSnapshot = { state: CONNECTION_STATES.IDLE, closeCode: null, epoch: null, lastSeq: 0, attempt: 0 };

/** Connection state for status bar / banners. Also keeps the connection alive while mounted. */
export function useEventsConnection(projectId: string | null): EventsConnectionSnapshot {
  useEffect(() => (projectId ? retainEventsManager(projectId) : undefined), [projectId]);
  const manager = projectId ? getEventsManager(projectId) : null;
  return useSyncExternalStore(
    manager ? manager.subscribeState : noopSubscribe,
    manager ? manager.getSnapshot : () => IDLE_SNAPSHOT,
    () => IDLE_SNAPSHOT,
  );
}

const noopSubscribe = () => () => {};

/**
 * Subscribes `handler` to envelopes of the given types (all types when `types`
 * is null) for as long as the component is mounted. The handler may change
 * between renders without resubscribing. Keeps the connection alive.
 *
 * ```ts
 * useProjectEvents(projectId, ['build.status', 'artifact.ready'], (event) => { … });
 * ```
 */
export function useProjectEvents(
  projectId: string | null,
  types: readonly ProjectEventType[] | null,
  handler: EnvelopeHandler,
): void {
  const onEvent = useEffectEvent(handler);
  const typesKey = types ? [...types].sort().join(',') : '*';
  useEffect(() => {
    if (!projectId) return;
    const release = retainEventsManager(projectId);
    const list = typesKey === '*' ? null : (typesKey.split(',') as ProjectEventType[]);
    const off = getEventsManager(projectId).on(list, (event) => onEvent(event));
    return () => {
      off();
      release();
    };
  }, [projectId, typesKey]);
}

/** Called after `resync_required`, an epoch change (backend restart) or a sequence gap: refetch state. */
export function useProjectResync(projectId: string | null, handler: ResyncHandler): void {
  const onResync = useEffectEvent(handler);
  useEffect(() => {
    if (!projectId) return;
    const release = retainEventsManager(projectId);
    const off = getEventsManager(projectId).onResync((reason) => onResync(reason));
    return () => {
      off();
      release();
    };
  }, [projectId]);
}
