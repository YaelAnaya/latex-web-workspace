import type { DocVersion } from '@/lib/api-contract';
import { projectPath } from '@/lib/api';
import { websocketUrl, type SocketFactory, type SocketLike } from '@/features/editor-shell/lib/events';
import {
  LSP_MAX_IN_FLIGHT,
  LSP_METHODS,
  parseServerMessage,
  type LspClientMessage,
  type LspDiagnosticsMessage,
  type LspMethod,
  type LspResponseMessage,
  type LspServerState,
  type WireError,
} from './lsp-protocol';

/**
 * Client for the bounded LSP RPC over `WS /api/v1/projects/{id}/lsp` (TRD §4).
 *
 * - Documents are synchronised with full text (`open` / `change` / `close` /
 *   `save`). Changes are coalesced (debounced) and always flushed before a
 *   request for the same path, so the server knows the version it is asked about.
 * - Every message carries a `requestId`; responses are correlated by it. At most
 *   16 requests are in flight; extra requests wait in a FIFO queue.
 * - Aborting a request removes it from the queue or sends `cancel`.
 * - Responses for an older version (`stale: true`, or a version that no longer
 *   matches the buffer) are reported as stale; callers drop them.
 * - Reconnects with backoff and re-sends `open` for every tracked document;
 *   in-flight requests fail with `UNAVAILABLE` (nothing stale is replayed).
 * - Close codes 1008/4403/4404 are terminal (e.g. project not trusted).
 */

export const LSP_CONNECTION = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  OPEN: 'open',
  RECONNECTING: 'reconnecting',
  /** Terminal close (auth / not trusted / not found). */
  CLOSED: 'closed',
} as const;
export type LspConnection = (typeof LSP_CONNECTION)[keyof typeof LSP_CONNECTION];

export interface LspClientSnapshot {
  connection: LspConnection;
  server: LspServerState | null;
  detail: string | null;
  serverVersion: string | null;
  methods: readonly LspMethod[];
  closeCode: number | null;
  /** Last protocol error code sent by the server before closing (e.g. PROJECT_NOT_TRUSTED). */
  errorCode: string | null;
}

export interface LspRequestResult<T> {
  stale: boolean;
  version: DocVersion | null;
  result: T | null;
}

export class LspRequestError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = 'LspRequestError';
    this.code = code;
    this.retryable = retryable;
  }
}

export const LSP_CLIENT_ERRORS = { UNAVAILABLE: 'UNAVAILABLE', ABORTED: 'ABORTED', NOT_OPEN: 'NOT_OPEN' } as const;

export interface LspClientOptions {
  projectId: string;
  url?: string;
  socketFactory?: SocketFactory;
  baseDelayMs?: number;
  maxDelayMs?: number;
  random?: () => number;
  /** Debounce for coalescing `change` messages (ms). */
  changeDebounceMs?: number;
  maxInFlight?: number;
  onDiagnostics?: (message: LspDiagnosticsMessage) => void;
  /** Connection lost (diagnostics become unconfirmed). */
  onDisconnect?: () => void;
}

interface TrackedDocument {
  version: DocVersion;
  getText: () => string;
  /** Version last sent to the server on the current socket. */
  sent: DocVersion | null;
  changeTimer: ReturnType<typeof setTimeout> | null;
}

type RequestMethod = 'complete' | 'resolve' | 'hover' | 'definition' | 'references' | 'symbols';

interface PendingRequest {
  requestId: string;
  method: RequestMethod;
  path: string;
  params: Record<string, unknown>;
  resolve: (value: LspRequestResult<unknown>) => void;
  reject: (error: Error) => void;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | null;
  sent: boolean;
}

const TERMINAL = new Set([1008, 4403, 4404]);

const sameVersion = (a: DocVersion | null | undefined, b: DocVersion | null | undefined) =>
  !!a && !!b && a.generation === b.generation && a.version === b.version;

export class LspClient {
  private readonly options: Required<Omit<LspClientOptions, 'onDiagnostics' | 'onDisconnect' | 'url'>> &
    Pick<LspClientOptions, 'onDiagnostics' | 'onDisconnect'> & { url: string };
  private socket: SocketLike | null = null;
  private open = false;
  private stopped = true;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private counter = 0;
  private readonly docs = new Map<string, TrackedDocument>();
  private readonly inFlight = new Map<string, PendingRequest>();
  private readonly queue: PendingRequest[] = [];
  private snapshot: LspClientSnapshot = {
    connection: LSP_CONNECTION.IDLE,
    server: null,
    detail: null,
    serverVersion: null,
    methods: [],
    closeCode: null,
    errorCode: null,
  };
  private readonly listeners = new Set<() => void>();

  constructor(options: LspClientOptions) {
    this.options = {
      projectId: options.projectId,
      url: options.url ?? websocketUrl(projectPath(options.projectId, '/lsp')),
      socketFactory: options.socketFactory ?? ((url) => new WebSocket(url)),
      baseDelayMs: options.baseDelayMs ?? 1000,
      maxDelayMs: options.maxDelayMs ?? 30_000,
      random: options.random ?? Math.random,
      changeDebounceMs: options.changeDebounceMs ?? 150,
      maxInFlight: options.maxInFlight ?? LSP_MAX_IN_FLIGHT,
      onDiagnostics: options.onDiagnostics,
      onDisconnect: options.onDisconnect,
    };
  }

  /* ---------- external store ---------- */

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LspClientSnapshot => this.snapshot;

  private setSnapshot(patch: Partial<LspClientSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Whether the server advertised `method` in its last status frame (e.g. `resolve`). */
  supportsMethod(method: LspMethod): boolean {
    return this.snapshot.methods.includes(method);
  }

  /** Whether requests can be sent now. */
  isReady(): boolean {
    return this.open;
  }

  /* ---------- lifecycle ---------- */

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    for (const doc of this.docs.values()) if (doc.changeTimer) clearTimeout(doc.changeTimer);
    this.teardownSocket(1000);
    this.failAll(LSP_CLIENT_ERRORS.UNAVAILABLE, 'LSP client stopped');
    this.setSnapshot({ connection: LSP_CONNECTION.IDLE });
  }

  /** Manual retry (status bar "Retry"). */
  retry(): void {
    if (this.stopped) return;
    if (this.open) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.attempt = 0;
    this.teardownSocket(1000);
    this.connect();
  }

  private connect(): void {
    this.setSnapshot({ connection: this.attempt === 0 ? LSP_CONNECTION.CONNECTING : LSP_CONNECTION.RECONNECTING, closeCode: null });
    let socket: SocketLike;
    try {
      socket = this.options.socketFactory(this.options.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.open = true;
      this.attempt = 0;
      this.setSnapshot({ connection: LSP_CONNECTION.OPEN, errorCode: null });
      // Re-open every tracked document with its current text and version.
      for (const [path, doc] of this.docs) {
        doc.sent = null;
        this.sendOpen(path, doc);
      }
      this.pump();
    };
    socket.onmessage = (event) => this.handleMessage(event.data);
    socket.onerror = () => {};
    socket.onclose = (event) => this.handleClose(event.code);
  }

  private teardownSocket(code: number): void {
    const socket = this.socket;
    this.socket = null;
    this.open = false;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    try {
      socket.close(code);
    } catch {
      /* ignore */
    }
  }

  private handleClose(code: number): void {
    this.socket = null;
    const wasOpen = this.open;
    this.open = false;
    for (const doc of this.docs.values()) doc.sent = null;
    this.failAll(LSP_CLIENT_ERRORS.UNAVAILABLE, 'LSP connection closed');
    if (wasOpen) this.options.onDisconnect?.();
    if (this.stopped) return;
    if (TERMINAL.has(code)) {
      this.setSnapshot({ connection: LSP_CONNECTION.CLOSED, closeCode: code, server: null });
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const exp = Math.min(this.options.maxDelayMs, this.options.baseDelayMs * 2 ** this.attempt);
    const delay = Math.round(exp * (0.5 + this.options.random() / 2));
    this.attempt += 1;
    this.setSnapshot({ connection: LSP_CONNECTION.RECONNECTING });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  /* ---------- documents ---------- */

  hasDocument(path: string): boolean {
    return this.docs.has(path);
  }

  /** Starts tracking a document and sends `open` (now or on connect). */
  openDocument(path: string, version: DocVersion, getText: () => string): void {
    const existing = this.docs.get(path);
    if (existing?.changeTimer) clearTimeout(existing.changeTimer);
    const doc: TrackedDocument = { version, getText, sent: null, changeTimer: null };
    this.docs.set(path, doc);
    if (this.open) this.sendOpen(path, doc);
  }

  /** Buffer changed: coalesce and send the full text after a short debounce. */
  changeDocument(path: string, version: DocVersion): void {
    const doc = this.docs.get(path);
    if (!doc) return;
    doc.version = version;
    if (doc.changeTimer) clearTimeout(doc.changeTimer);
    doc.changeTimer = setTimeout(() => {
      doc.changeTimer = null;
      this.flushChange(path);
    }, this.options.changeDebounceMs);
  }

  closeDocument(path: string): void {
    const doc = this.docs.get(path);
    if (!doc) return;
    if (doc.changeTimer) clearTimeout(doc.changeTimer);
    this.docs.delete(path);
    if (this.open) this.send({ requestId: this.nextId(), method: 'close', path, version: doc.sent ?? doc.version });
  }

  /** Re-keys a tracked document (rename): close the old path, open the new one. */
  renameDocument(from: string, to: string, version: DocVersion, getText: () => string): void {
    this.closeDocument(from);
    this.openDocument(to, version, getText);
  }

  saveDocument(path: string): void {
    const doc = this.docs.get(path);
    if (!doc || !this.open) return;
    this.flushChange(path);
    this.send({ requestId: this.nextId(), method: 'save', path, version: doc.version });
  }

  /** Sends a pending change immediately (before a request about this path). */
  flushChange(path: string): void {
    const doc = this.docs.get(path);
    if (!doc || !this.open) return;
    if (doc.changeTimer) {
      clearTimeout(doc.changeTimer);
      doc.changeTimer = null;
    }
    if (sameVersion(doc.sent, doc.version)) return;
    if (!doc.sent || doc.sent.generation !== doc.version.generation) {
      this.sendOpen(path, doc);
      return;
    }
    this.send({ requestId: this.nextId(), method: 'change', path, version: doc.version, params: { text: doc.getText() } });
    doc.sent = doc.version;
  }

  private sendOpen(path: string, doc: TrackedDocument): void {
    this.send({ requestId: this.nextId(), method: 'open', path, version: doc.version, params: { text: doc.getText() } });
    doc.sent = doc.version;
  }

  /* ---------- requests ---------- */

  request<T>(method: RequestMethod, path: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<LspRequestResult<T>> {
    return new Promise<LspRequestResult<T>>((resolve, reject) => {
      if (!this.open) {
        reject(new LspRequestError(LSP_CLIENT_ERRORS.UNAVAILABLE, 'LSP is not connected', true));
        return;
      }
      if (!this.docs.has(path)) {
        reject(new LspRequestError(LSP_CLIENT_ERRORS.NOT_OPEN, `${path} is not open in the LSP client`));
        return;
      }
      if (signal?.aborted) {
        reject(new LspRequestError(LSP_CLIENT_ERRORS.ABORTED, 'aborted'));
        return;
      }
      const pending: PendingRequest = {
        requestId: this.nextId(),
        method,
        path,
        params,
        resolve: resolve as (value: LspRequestResult<unknown>) => void,
        reject,
        signal,
        onAbort: null,
        sent: false,
      };
      if (signal) {
        pending.onAbort = () => this.abort(pending);
        signal.addEventListener('abort', pending.onAbort, { once: true });
      }
      this.queue.push(pending);
      this.pump();
    });
  }

  /** Number of requests currently awaiting a response (≤ maxInFlight). */
  inFlightCount(): number {
    return this.inFlight.size;
  }

  private pump(): void {
    while (this.open && this.inFlight.size < this.options.maxInFlight && this.queue.length > 0) {
      const pending = this.queue.shift()!;
      const doc = this.docs.get(pending.path);
      if (!doc) {
        this.settle(pending);
        pending.reject(new LspRequestError(LSP_CLIENT_ERRORS.NOT_OPEN, `${pending.path} is not open`));
        continue;
      }
      this.flushChange(pending.path);
      pending.sent = true;
      this.inFlight.set(pending.requestId, pending);
      this.send({
        requestId: pending.requestId,
        method: pending.method,
        path: pending.path,
        version: doc.version,
        params: pending.params,
      } as LspClientMessage);
    }
  }

  private abort(pending: PendingRequest): void {
    const index = this.queue.indexOf(pending);
    if (index >= 0) this.queue.splice(index, 1);
    if (this.inFlight.has(pending.requestId)) {
      this.inFlight.delete(pending.requestId);
      if (this.open) this.send({ requestId: this.nextId(), method: 'cancel', params: { requestId: pending.requestId } });
    }
    this.settle(pending);
    pending.reject(new LspRequestError(LSP_CLIENT_ERRORS.ABORTED, 'aborted'));
    this.pump();
  }

  private settle(pending: PendingRequest): void {
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort);
    pending.onAbort = null;
  }

  private failAll(code: string, message: string): void {
    const all = [...this.inFlight.values(), ...this.queue];
    this.inFlight.clear();
    this.queue.length = 0;
    for (const pending of all) {
      this.settle(pending);
      pending.reject(new LspRequestError(code, message, true));
    }
  }

  /* ---------- wire ---------- */

  private nextId(): string {
    this.counter += 1;
    return `c${this.counter}`;
  }

  private send(message: LspClientMessage): void {
    try {
      this.socket?.send(JSON.stringify(message));
    } catch {
      /* the close handler deals with it */
    }
  }

  private handleMessage(raw: unknown): void {
    const message = parseServerMessage(raw);
    if (!message) return;
    switch (message.type) {
      case 'response':
        this.handleResponse(message);
        return;
      case 'diagnostics':
        this.options.onDiagnostics?.(message);
        return;
      case 'status':
        this.setSnapshot({
          server: message.state,
          detail: message.detail ?? null,
          serverVersion: message.serverVersion ?? this.snapshot.serverVersion,
          methods: message.methods ?? [],
        });
        return;
      case 'error':
        this.setSnapshot({ errorCode: message.code, detail: message.detail });
        return;
    }
  }

  private handleResponse(message: LspResponseMessage): void {
    const pending = this.inFlight.get(message.requestId);
    if (!pending) return; // notification ack, cancelled or unknown: ignore
    this.inFlight.delete(message.requestId);
    this.settle(pending);
    if (message.error) {
      const error: WireError = message.error;
      pending.reject(new LspRequestError(error.code, error.message, error.retryable ?? false));
    } else {
      const current = this.docs.get(pending.path)?.version ?? null;
      const version = message.version ?? null;
      const stale = message.stale === true || (version !== null && !sameVersion(version, current));
      pending.resolve({ stale, version, result: stale ? null : (message.result ?? null) });
    }
    this.pump();
  }
}

export { LSP_METHODS };
