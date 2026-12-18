import type { CompletionSource } from '@codemirror/autocomplete';
import type { Diagnostic, DocumentSnapshot, DocVersion } from '@/lib/api-contract';
import type { SaveDocumentInput, SaveDocumentResult } from '../api';
import { DocumentController, NOTICES, type Notice } from './document-controller';
import { EditorDiagnostics } from './editor-diagnostics';
import { EditorSession } from './editor-session';
import { CommandRegistry, createEditorExtensions } from './extensions';
import { LocationHistory, type HistoryLocation } from './location-history';
import { nullLspAdapter, type LspAdapter, type LspLocation, type LspSymbol } from './lsp-adapter';
import { LspClient, type LspClientOptions } from './lsp-client';
import { clearLspDiagnostics, markLspDiagnosticsStale, setLspDiagnostics } from './lsp-diagnostics';
import { isLspPath, type LspDiagnosticsMessage } from './lsp-protocol';
import { LANGUAGE_IDS } from './languages';
import { createWsLspAdapter } from './lsp-ws-adapter';

/**
 * Per-project editor services (one instance per mounted workspace): the
 * EditorSession (text owner), the document controller (open/save/conflicts),
 * the LSP client + adapter, merged diagnostics, location history, references
 * and outline state. Plain TypeScript; React binds through the stores'
 * `subscribe/getSnapshot`.
 */

export interface ReferencesState {
  status: 'idle' | 'loading' | 'done';
  origin: LspLocation | null;
  /** Label of the symbol the search was made for (best effort). */
  query: string;
  locations: readonly LspLocation[];
  kind: 'references' | 'definitions';
}

export interface OutlineState {
  path: string | null;
  version: DocVersion | null;
  symbols: readonly LspSymbol[];
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
}

class Store<T> {
  private value: T;
  private readonly listeners = new Set<() => void>();
  constructor(initial: T) {
    this.value = initial;
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getSnapshot = (): T => this.value;
  set(next: T): void {
    this.value = next;
    for (const listener of [...this.listeners]) listener();
  }
}

export interface EditorWorkspaceOptions {
  projectId: string;
  fetchDocument: (path: string) => Promise<DocumentSnapshot>;
  saveDocument: (input: SaveDocumentInput) => Promise<SaveDocumentResult>;
  getLeaseGeneration: () => string | null;
  notify: (notice: Notice) => void;
  lspClientOptions?: Partial<LspClientOptions>;
  /** Debounce for outline refresh after edits (ms). */
  outlineDebounceMs?: number;
}

export class EditorWorkspace {
  readonly projectId: string;
  readonly commands = new CommandRegistry();
  readonly session: EditorSession;
  readonly history = new LocationHistory();
  readonly diagnostics: EditorDiagnostics;
  readonly documents: DocumentController;
  readonly references = new Store<ReferencesState>({ status: 'idle', origin: null, query: '', locations: [], kind: 'references' });
  readonly outline = new Store<OutlineState>({ path: null, version: null, symbols: [], status: 'idle' });
  private readonly lspStore = new Store<LspClient | null>(null);
  private lsp: LspClient | null = null;
  private adapter: LspAdapter = nullLspAdapter;
  private readonly options: EditorWorkspaceOptions;
  private readonly disposers: (() => void)[] = [];
  private outlineTimer: ReturnType<typeof setTimeout> | null = null;
  private outlineAbort: AbortController | null = null;
  private offLspStatus: (() => void) | null = null;
  /** Late-bound hooks the React layer sets (references panel, savedHooks…). */
  onShowReferences: (() => void) | null = null;
  onSaved: ((path: string, version: number, result: SaveDocumentResult) => void) | null = null;
  onDiscarded: ((path: string, version: number) => void) | null = null;
  onLeaseError: (() => void) | null = null;
  /** Extra completion for LaTeX buffers, next to the LSP's (library references inside `\cite{}`, ADR-0007). */
  private extraCompletion: CompletionSource | null = null;

  /** Installs (or removes, with `null`) the extra completion source; open tabs pick it up at once. */
  setExtraCompletion(source: CompletionSource | null): void {
    this.extraCompletion = source;
  }

  constructor(options: EditorWorkspaceOptions) {
    this.options = options;
    this.projectId = options.projectId;
    const commands = this.commands;
    this.session = new EditorSession((path, languageId) =>
      createEditorExtensions({
        path,
        languageId,
        label: path,
        commands: {
          save: () => commands.run('save'),
          saveAll: () => commands.run('saveAll'),
          build: () => commands.run('build'),
          forwardSync: () => commands.run('forwardSync'),
          insertEquation: () => commands.run('insertEquation'),
          insertTable: () => commands.run('insertTable'),
        },
        lsp: {
          adapter: () => this.adapter,
          documentRef: () => this.documentRef(path),
          onDefinition: (locations, origin) => this.onDefinition(locations, origin),
          onReferences: (locations, origin) => this.showReferences(locations, origin, 'references'),
        },
        navigation: { back: () => void this.goBack(), forward: () => void this.goForward() },
        completions: languageId === LANGUAGE_IDS.LATEX ? [(context) => this.extraCompletion?.(context) ?? null] : [],
      }),
    );
    this.diagnostics = new EditorDiagnostics(this.session);
    this.documents = new DocumentController({
      session: this.session,
      fetchDocument: options.fetchDocument,
      saveDocument: options.saveDocument,
      getLeaseGeneration: options.getLeaseGeneration,
      notify: options.notify,
      onSaved: (path, version, result) => {
        this.lsp?.saveDocument(path);
        this.onSaved?.(path, version, result);
      },
      onDiscarded: (path, version) => this.onDiscarded?.(path, version),
      onLeaseError: () => this.onLeaseError?.(),
    });
  }

  /* ---------- LSP ---------- */

  get lspClient(): LspClient | null {
    return this.lsp;
  }

  /** Subscribe to LSP client replacement (enable/disable on trust changes). */
  subscribeLspClient = this.lspStore.subscribe;
  getLspClient = this.lspStore.getSnapshot;

  private documentRef(path: string) {
    if (!this.lsp || !this.lsp.isReady() || !isLspPath(path) || !this.lsp.hasDocument(path)) return null;
    const version = this.session.getDocumentVersion(path);
    return version ? { path, version } : null;
  }

  /** Starts the LSP client (trusted projects only). Idempotent. */
  enableLsp(): void {
    if (this.lsp) return;
    const client = new LspClient({
      projectId: this.projectId,
      onDiagnostics: (message) => this.onLspDiagnostics(message),
      onDisconnect: () => markLspDiagnosticsStale(this.projectId),
      ...this.options.lspClientOptions,
    });
    this.lsp = client;
    this.adapter = createWsLspAdapter(client);
    for (const path of this.session.paths()) this.trackInLsp(path);
    client.start();
    let wasReady = false;
    this.offLspStatus = client.subscribe(() => {
      const ready = client.isReady();
      if (ready && !wasReady) this.scheduleOutline(0);
      wasReady = ready;
    });
    this.lspStore.set(client);
  }

  disableLsp(): void {
    if (!this.lsp) return;
    this.offLspStatus?.();
    this.offLspStatus = null;
    this.lsp.stop();
    this.lsp = null;
    this.adapter = nullLspAdapter;
    clearLspDiagnostics(this.projectId);
    for (const path of this.session.paths()) this.diagnostics.set('lsp', path, []);
    this.outline.set({ path: null, version: null, symbols: [], status: 'unavailable' });
    this.lspStore.set(null);
  }

  private trackInLsp(path: string): void {
    if (!this.lsp || !isLspPath(path)) return;
    const version = this.session.getDocumentVersion(path);
    if (!version) return;
    this.lsp.openDocument(path, version, () => this.session.getText(path) ?? '');
  }

  private onLspDiagnostics(message: LspDiagnosticsMessage): void {
    const current = this.session.getDocumentVersion(message.path);
    const unconfirmed = !!message.version && !!current && (message.version.generation !== current.generation || message.version.version !== current.version);
    const list: Diagnostic[] = message.diagnostics.map((d) => {
      const out: Diagnostic = {
        source: 'lsp',
        message: d.message,
        severity: d.severity,
        path: d.path || message.path,
        range: d.range,
        stale: d.stale === true || unconfirmed,
      };
      const version = d.version ?? message.version;
      if (version) out.version = version;
      return out;
    });
    setLspDiagnostics(this.projectId, message.path, list);
    this.diagnostics.set('lsp', message.path, list);
  }

  /* ---------- lifecycle ---------- */

  /** Wires session ↔ LSP/outline listeners. Returns a disposer. */
  start(): () => void {
    const off = this.session.addDocumentListener({
      opened: (path) => {
        this.trackInLsp(path);
        this.scheduleOutline(0);
      },
      changed: (path) => {
        const version = this.session.getDocumentVersion(path);
        if (version) this.lsp?.changeDocument(path, version);
        if (path === this.session.getActivePath()) this.scheduleOutline();
      },
      closed: (path) => {
        this.lsp?.closeDocument(path);
        this.diagnostics.set('lsp', path, []);
        clearLspDiagnostics(this.projectId, path);
      },
      renamed: (from, to) => {
        this.lsp?.closeDocument(from);
        this.trackInLsp(to);
        clearLspDiagnostics(this.projectId, from);
        this.history.rename(from, to);
      },
    });
    let lastActive = this.session.getActivePath();
    const offTabs = this.session.subscribe(() => {
      const active = this.session.getActivePath();
      if (active !== lastActive) {
        lastActive = active;
        this.scheduleOutline(0);
      }
    });
    this.disposers.push(off, offTabs);
    return () => this.dispose();
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    if (this.outlineTimer) clearTimeout(this.outlineTimer);
    this.outlineAbort?.abort();
    this.disableLsp();
  }

  /* ---------- navigation ---------- */

  currentLocation(): HistoryLocation | null {
    const path = this.session.getActivePath();
    if (!path) return null;
    const position = this.session.getCursor(path);
    return position ? { path, position } : null;
  }

  /** Opens the file if needed and selects the range. */
  async reveal(location: LspLocation, options: { focus?: boolean; record?: boolean } = {}): Promise<boolean> {
    const from = this.currentLocation();
    const outcome = await this.documents.open(location.path);
    if (outcome !== 'opened' && outcome !== 'activated') return false;
    if (options.record !== false && from && (from.path !== location.path || from.position.line !== location.range.start.line)) {
      this.history.push(from);
    }
    this.session.setSelection(location.path, location.range.start, location.range.end, { scroll: 'center', focus: options.focus !== false });
    return true;
  }

  async goBack(): Promise<boolean> {
    const target = this.history.goBack(this.currentLocation());
    if (!target) return false;
    return this.reveal({ path: target.path, range: { start: target.position, end: target.position } }, { record: false });
  }

  async goForward(): Promise<boolean> {
    const target = this.history.goForward(this.currentLocation());
    if (!target) return false;
    return this.reveal({ path: target.path, range: { start: target.position, end: target.position } }, { record: false });
  }

  private onDefinition(locations: LspLocation[], origin: LspLocation): void {
    if (locations.length === 1) void this.reveal(locations[0]!);
    else if (locations.length > 1) this.showReferences(locations, origin, 'definitions');
    else this.options.notify({ kind: NOTICES.NO_DEFINITION, path: origin.path });
  }

  /** Runs a references search at the cursor of the active tab (menu/command equivalent of Shift+F12). */
  async findReferencesAtCursor(): Promise<void> {
    const path = this.session.getActivePath();
    const ref = path ? this.documentRef(path) : null;
    const position = path ? this.session.getCursor(path) : null;
    if (!path || !ref || !position) return;
    const origin: LspLocation = { path, range: { start: position, end: position } };
    this.references.set({ status: 'loading', origin, query: this.wordAt(path, position), locations: [], kind: 'references' });
    this.onShowReferences?.();
    const locations = await this.adapter.references(ref, position, new AbortController().signal).catch(() => []);
    this.showReferences(locations, origin, 'references');
  }

  private wordAt(path: string, position: { line: number; character: number }): string {
    const state = this.session.getState(path);
    if (!state) return '';
    const line = state.doc.line(Math.min(position.line + 1, state.doc.lines));
    const text = line.text;
    let start = Math.min(position.character, text.length);
    let end = start;
    while (start > 0 && /[\w@:\\-]/.test(text[start - 1]!)) start--;
    while (end < text.length && /[\w@:-]/.test(text[end]!)) end++;
    return text.slice(start, end);
  }

  showReferences(locations: readonly LspLocation[], origin: LspLocation, kind: ReferencesState['kind']): void {
    this.references.set({ status: 'done', origin, query: this.wordAt(origin.path, origin.range.start), locations, kind });
    this.onShowReferences?.();
  }

  /* ---------- outline ---------- */

  private scheduleOutline(delay = this.options.outlineDebounceMs ?? 600): void {
    if (this.outlineTimer) clearTimeout(this.outlineTimer);
    this.outlineTimer = setTimeout(() => {
      this.outlineTimer = null;
      void this.refreshOutline();
    }, delay);
  }

  async refreshOutline(): Promise<void> {
    const path = this.session.getActivePath();
    if (!path) {
      this.outline.set({ path: null, version: null, symbols: [], status: 'idle' });
      return;
    }
    const ref = this.documentRef(path);
    if (!ref || !this.adapter.symbols) {
      const previous = this.outline.getSnapshot();
      this.outline.set({ ...previous, path, status: this.lsp ? (previous.path === path ? previous.status : 'loading') : 'unavailable' });
      return;
    }
    this.outlineAbort?.abort();
    const controller = new AbortController();
    this.outlineAbort = controller;
    const previous = this.outline.getSnapshot();
    if (previous.path !== path) this.outline.set({ path, version: null, symbols: [], status: 'loading' });
    const result = await this.adapter.symbols(ref, controller.signal).catch(() => null);
    if (controller.signal.aborted || this.session.getActivePath() !== path) return;
    if (!result) {
      // Stale or failed: keep the last good tree; a newer version is already scheduled.
      if (this.outline.getSnapshot().status === 'loading') this.outline.set({ path, version: null, symbols: [], status: 'idle' });
      return;
    }
    this.outline.set({ path, version: result.version, symbols: result.symbols, status: 'ready' });
  }
}
