import { Compartment, EditorSelection, EditorState, StateEffect, Text, type ChangeSpec, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { DocumentSnapshot, DocVersion, Eol, Hash, Position } from '@/lib/api-contract';
import { offsetToPosition, positionToOffset } from './positions';
import { languageIdForPath, type LanguageId } from './languages';
import { decodeText, saveRequiresConfirmation, serializeText, type DecodedText } from './text-format';

/**
 * Owns the open tabs of one project. Each tab keeps its own CodeMirror
 * `EditorState` (doc, selection, undo history) plus a scroll snapshot, and
 * one shared `EditorView` swaps states on tab switch. Text lives only in
 * CodeMirror state — never in React Query or Zustand (TRD §2).
 *
 * React reads tab metadata through `subscribe`/`getSnapshot`
 * (useSyncExternalStore); snapshots are immutable and only replaced when
 * metadata actually changes, so typing does not re-render the tab bar.
 */

export interface TabInfo {
  path: string;
  name: string;
  dirty: boolean;
  languageId: LanguageId;
  eol: Eol;
  bom: boolean;
}

export interface SessionSnapshot {
  tabs: readonly TabInfo[];
  activePath: string | null;
  /** Session-wide read-only (lease held elsewhere / lost). */
  readOnly: boolean;
}

/** Lifecycle notifications for LSP sync, draft persistence and session restore. */
export interface DocumentListener {
  opened?(path: string): void;
  /** Called after every doc change with the new buffer version. */
  changed?(path: string, version: number): void;
  closed?(path: string): void;
  renamed?(from: string, to: string): void;
}

export interface DocumentFormat {
  eol: Eol;
  bom: boolean;
  /** EOL actually written on save (MIXED resolves to the dominant one). */
  saveEol: 'LF' | 'CRLF';
}

export interface SaveRequest {
  path: string;
  /** Exact text to write (EOL/BOM re-applied) — what the bytes on disk will be. */
  text: string;
  /** LF buffer text without BOM — the PUT P/document payload (the server re-applies EOL/BOM). */
  lfText: string;
  /** Buffer version the save covers (drafts with version ≤ this are dropped server-side). */
  version: number;
  eol: Eol;
  bom: boolean;
  /** For `If-Match` (TRD §3). */
  baseHash: Hash;
  /** The LF doc being saved — pass back to markSaved. */
  doc: Text;
  /** MIXED EOL: the UI must confirm before writing. */
  requiresConfirmation: boolean;
}

interface TabRecord {
  path: string;
  state: EditorState;
  baseDoc: Text;
  baseHash: Hash;
  format: Pick<DecodedText, 'eol' | 'bom' | 'saveEol'>;
  dirty: boolean;
  scroll: StateEffect<unknown> | null;
  languageId: LanguageId;
  /** LSP generation: opaque, new per open. */
  generation: string;
  /** Monotonic buffer version (session-wide counter, so it never goes back per path). */
  version: number;
}

export type ExtensionsFactory = (path: string, languageId: LanguageId) => Extension;

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

let generationCounter = 0;
function newGeneration(): string {
  generationCounter += 1;
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
  return `g${Date.now().toString(36)}-${random}-${generationCounter}`;
}

/** Minimal single replacement turning `oldText` into `newText` (keeps cursor/selection stable). */
export function minimalChange(oldText: string, newText: string): ChangeSpec | null {
  if (oldText === newText) return null;
  let start = 0;
  const max = Math.min(oldText.length, newText.length);
  while (start < max && oldText.charCodeAt(start) === newText.charCodeAt(start)) start++;
  let endOld = oldText.length;
  let endNew = newText.length;
  while (endOld > start && endNew > start && oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)) {
    endOld--;
    endNew--;
  }
  // Do not split a surrogate pair.
  if (start > 0 && start < oldText.length && /[\uDC00-\uDFFF]/.test(oldText.charAt(start))) start--;
  return { from: start, to: endOld, insert: newText.slice(start, endNew) };
}

export class EditorSession {
  private readonly tabs = new Map<string, TabRecord>();
  private order: string[] = [];
  private activePath: string | null = null;
  private view: EditorView | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: SessionSnapshot = { tabs: [], activePath: null, readOnly: false };
  private readonly extensions: ExtensionsFactory;
  private readonly documentListeners = new Set<DocumentListener>();
  /** Seeded from the clock so versions also grow across page reloads (draft monotonicity). */
  private versionCounter = Date.now();
  private readOnly = false;
  private readonly readOnlyCompartment = new Compartment();

  constructor(extensions: ExtensionsFactory = () => []) {
    this.extensions = extensions;
  }

  /* ---------- document listeners ---------- */

  addDocumentListener(listener: DocumentListener): () => void {
    this.documentListeners.add(listener);
    return () => this.documentListeners.delete(listener);
  }

  private notify<K extends keyof DocumentListener>(kind: K, ...args: Parameters<NonNullable<DocumentListener[K]>>): void {
    for (const listener of [...this.documentListeners]) {
      try {
        (listener[kind] as ((...a: typeof args) => void) | undefined)?.(...args);
      } catch (error) {
        console.error('editor-session listener failed', kind, error);
      }
    }
  }

  private nextVersion(): number {
    this.versionCounter += 1;
    return this.versionCounter;
  }

  private readOnlyExtension(): Extension {
    return [EditorState.readOnly.of(this.readOnly), EditorView.editable.of(!this.readOnly)];
  }

  private createState(path: string, languageId: LanguageId, doc: string): EditorState {
    return EditorState.create({ doc, extensions: [this.readOnlyCompartment.of(this.readOnlyExtension()), this.extensions(path, languageId)] });
  }

  /* ---------- external store ---------- */

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SessionSnapshot => this.snapshot;

  private emit(): void {
    this.snapshot = {
      readOnly: this.readOnly,
      activePath: this.activePath,
      tabs: this.order.map((path) => {
        const tab = this.tabs.get(path)!;
        return {
          path,
          name: basename(path),
          dirty: tab.dirty,
          languageId: tab.languageId,
          eol: tab.format.eol,
          bom: tab.format.bom,
        };
      }),
    };
    for (const listener of this.listeners) listener();
  }

  /* ---------- view binding ---------- */

  attachView(view: EditorView): void {
    this.view = view;
    const active = this.activeTab();
    if (active) this.showInView(active);
  }

  /** The bound view, for UI commands (toolbar, context menu); null before mount. */
  getView(): EditorView | null {
    return this.view;
  }

  detachView(): void {
    this.captureActive();
    this.view = null;
  }

  /** Must be called for every transaction the view dispatches. */
  applyTransaction(tr: Transaction): void {
    const tab = this.activeTab();
    if (!tab || !this.view) return;
    this.view.update([tr]);
    tab.state = this.view.state;
    if (tr.docChanged) {
      tab.version = this.nextVersion();
      this.updateDirty(tab);
      this.notify('changed', tab.path, tab.version);
    }
  }

  /* ---------- tabs ---------- */

  has(path: string): boolean {
    return this.tabs.has(path);
  }

  /** Opens (or re-focuses) a document. Disk text may contain CRLF/BOM. */
  open(doc: Pick<DocumentSnapshot, 'path' | 'text' | 'diskHash'> & Partial<Pick<DocumentSnapshot, 'eol' | 'bom'>>, activate = true): void {
    if (!this.tabs.has(doc.path)) {
      const hint: { eol?: Eol; bom?: boolean } = {};
      if (doc.eol) hint.eol = doc.eol;
      if (doc.bom !== undefined) hint.bom = doc.bom;
      const decoded = decodeText(doc.text, hint);
      const languageId = languageIdForPath(doc.path);
      const state = this.createState(doc.path, languageId, decoded.text);
      this.tabs.set(doc.path, {
        path: doc.path,
        state,
        baseDoc: state.doc,
        baseHash: doc.diskHash,
        format: { eol: decoded.eol, bom: decoded.bom, saveEol: decoded.saveEol },
        dirty: false,
        scroll: null,
        languageId,
        generation: newGeneration(),
        version: this.nextVersion(),
      });
      this.order = [...this.order, doc.path];
      this.notify('opened', doc.path);
    }
    if (activate) this.activate(doc.path);
    else this.emit();
  }

  activate(path: string): void {
    const next = this.tabs.get(path);
    if (!next) return;
    if (this.activePath !== path) {
      this.captureActive();
      this.activePath = path;
      this.showInView(next);
    }
    this.emit();
  }

  /** Closes a tab; returns false (and keeps it) if dirty and not forced. */
  close(path: string, force = false): boolean {
    const tab = this.tabs.get(path);
    if (!tab) return true;
    if (tab.dirty && !force) return false;
    const index = this.order.indexOf(path);
    this.tabs.delete(path);
    this.order = this.order.filter((p) => p !== path);
    if (this.activePath === path) {
      this.activePath = null;
      const neighbour = this.order[Math.min(index, this.order.length - 1)];
      if (neighbour) {
        this.activePath = neighbour;
        this.showInView(this.tabs.get(neighbour)!);
      }
    }
    this.emit();
    this.notify('closed', path);
    return true;
  }

  /** Open paths in tab order. */
  paths(): string[] {
    return [...this.order];
  }

  /** Re-keys a tab after a rename/move; keeps text, selection and undo history. */
  renamePath(from: string, to: string): boolean {
    const tab = this.tabs.get(from);
    if (!tab || this.tabs.has(to)) return false;
    const current = this.getState(from)!;
    const languageId = languageIdForPath(to);
    const tr = current.update({
      effects: StateEffect.reconfigure.of([this.readOnlyCompartment.of(this.readOnlyExtension()), this.extensions(to, languageId)]),
    });
    if (from === this.activePath && this.view) this.view.dispatch(tr);
    tab.state = from === this.activePath && this.view ? this.view.state : tr.state;
    tab.path = to;
    tab.languageId = languageId;
    this.tabs.delete(from);
    this.tabs.set(to, tab);
    this.order = this.order.map((p) => (p === from ? to : p));
    if (this.activePath === from) this.activePath = to;
    this.emit();
    this.notify('renamed', from, to);
    return true;
  }

  /* ---------- read-only ---------- */

  isReadOnly(): boolean {
    return this.readOnly;
  }

  /** Session-wide read-only (lease lost/held elsewhere). Buffers stay intact. */
  setReadOnly(readOnly: boolean): void {
    if (this.readOnly === readOnly) return;
    this.readOnly = readOnly;
    const effects = this.readOnlyCompartment.reconfigure(this.readOnlyExtension());
    for (const tab of this.tabs.values()) {
      if (tab.path === this.activePath && this.view) {
        this.view.dispatch({ effects });
        tab.state = this.view.state;
      } else {
        tab.state = tab.state.update({ effects }).state;
      }
    }
    this.emit();
  }

  /**
   * Applies a non-document transaction (diagnostics, effects) to a tab, active
   * or not. Must not change the document (use replaceContent for that).
   */
  applyToTab(path: string, build: (state: EditorState) => TransactionSpec): void {
    const tab = this.tabs.get(path);
    if (!tab) return;
    const state = this.getState(path)!;
    const spec = build(state);
    if (path === this.activePath && this.view) {
      this.view.dispatch(spec);
      tab.state = this.view.state;
    } else {
      tab.state = state.update(spec).state;
    }
  }

  /* ---------- versions / identity ---------- */

  getVersion(path: string): number | null {
    return this.tabs.get(path)?.version ?? null;
  }

  /** LSP identity of the buffer: `(generation, version)`. */
  getDocumentVersion(path: string): DocVersion | null {
    const tab = this.tabs.get(path);
    return tab ? { generation: tab.generation, version: tab.version } : null;
  }

  getBaseHash(path: string): Hash | null {
    return this.tabs.get(path)?.baseHash ?? null;
  }

  getFormat(path: string): DocumentFormat | null {
    const tab = this.tabs.get(path);
    return tab ? { ...tab.format } : null;
  }

  getText(path: string): string | null {
    return this.getState(path)?.doc.toString() ?? null;
  }

  /* ---------- cursor / scroll ---------- */

  getCursor(path: string): Position | null {
    const state = this.getState(path);
    return state ? offsetToPosition(state.doc, state.selection.main.head) : null;
  }

  /** Vertical scroll of the active tab (px); null for inactive tabs. */
  getScrollTop(path: string): number | null {
    return path === this.activePath && this.view ? this.view.scrollDOM.scrollTop : null;
  }

  /** Moves the cursor (and optional selection end) and scrolls it into view. */
  setSelection(path: string, anchor: Position, head: Position = anchor, options: { scroll?: 'center' | 'nearest'; focus?: boolean } = {}): void {
    const tab = this.tabs.get(path);
    if (!tab) return;
    const state = this.getState(path)!;
    const a = positionToOffset(state.doc, anchor);
    const h = positionToOffset(state.doc, head);
    const selection = EditorSelection.single(a, h);
    if (path === this.activePath && this.view) {
      this.view.dispatch({ selection, effects: EditorView.scrollIntoView(h, { y: options.scroll ?? 'center' }) });
      if (options.focus) this.view.focus();
    } else {
      tab.state = state.update({ selection }).state;
      tab.scroll = EditorView.scrollIntoView(h, { y: options.scroll ?? 'center' });
    }
  }

  /** Restores a scroll offset for a tab (applied when it is shown). */
  setScrollTop(path: string, scrollTop: number): void {
    const tab = this.tabs.get(path);
    if (!tab) return;
    if (path === this.activePath && this.view) this.view.scrollDOM.scrollTop = scrollTop;
    else {
      const state = this.getState(path)!;
      const pos = state.selection.main.head;
      tab.scroll = EditorView.scrollIntoView(pos, { y: 'start', yMargin: 0 });
    }
  }

  getActivePath(): string | null {
    return this.activePath;
  }

  /** The shared view, only while a tab is active (builders insert through it). */
  getActiveView(): EditorView | null {
    return this.activePath ? this.view : null;
  }

  /** Current state of a tab (live view state for the active one). */
  getState(path: string): EditorState | null {
    const tab = this.tabs.get(path);
    if (!tab) return null;
    if (path === this.activePath && this.view) return this.view.state;
    return tab.state;
  }

  /* ---------- save / dirty ---------- */

  isDirty(path: string): boolean {
    return this.tabs.get(path)?.dirty ?? false;
  }

  dirtyPaths(): string[] {
    return this.order.filter((p) => this.tabs.get(p)?.dirty);
  }

  buildSaveRequest(path: string): SaveRequest | null {
    const tab = this.tabs.get(path);
    const state = this.getState(path);
    if (!tab || !state) return null;
    const lfText = state.doc.toString();
    return {
      path,
      text: serializeText(lfText, tab.format),
      lfText,
      version: tab.version,
      eol: tab.format.eol === 'MIXED' ? tab.format.saveEol : tab.format.eol,
      bom: tab.format.bom,
      baseHash: tab.baseHash,
      doc: state.doc,
      requiresConfirmation: saveRequiresConfirmation(tab.format),
    };
  }

  /**
   * Records a confirmed save. `savedDoc` is the doc that was sent; edits made
   * while the request was in flight keep the tab dirty.
   */
  markSaved(path: string, newHash: Hash, savedDoc: Text): void {
    const tab = this.tabs.get(path);
    if (!tab) return;
    tab.baseDoc = savedDoc;
    tab.baseHash = newHash;
    if (tab.format.eol === 'MIXED') tab.format = { ...tab.format, eol: tab.format.saveEol };
    this.updateDirty(tab, true);
  }

  /** Replaces a clean tab's content after an external change (watcher event). Keeps the cursor when possible. */
  reloadClean(doc: Pick<DocumentSnapshot, 'path' | 'text' | 'diskHash'> & Partial<Pick<DocumentSnapshot, 'eol' | 'bom'>>): boolean {
    const tab = this.tabs.get(doc.path);
    if (!tab || tab.dirty) return false;
    this.replaceContent(doc, { asBase: true });
    return true;
  }

  /**
   * Replaces a tab's text with a minimal edit (selection is mapped, undo keeps it).
   * - `asBase: true` — the text is the disk content: base doc/hash/format follow (tab becomes clean).
   * - `asBase: false` — e.g. a restored draft: base stays, the tab becomes dirty.
   */
  replaceContent(
    doc: Pick<DocumentSnapshot, 'path' | 'text'> & Partial<Pick<DocumentSnapshot, 'diskHash' | 'eol' | 'bom'>>,
    options: { asBase: boolean },
  ): boolean {
    const tab = this.tabs.get(doc.path);
    if (!tab) return false;
    const hint: { eol?: Eol; bom?: boolean } = {};
    if (doc.eol) hint.eol = doc.eol;
    if (doc.bom !== undefined) hint.bom = doc.bom;
    const decoded = decodeText(doc.text, hint);
    const current = this.getState(doc.path)!;
    const change = minimalChange(current.doc.toString(), decoded.text);
    const active = doc.path === this.activePath && this.view;
    if (change) {
      // Bypass read-only: external reloads must apply even while the editor is locked.
      const tr = current.update({ changes: change, filter: false });
      if (active) {
        this.view!.update([tr]);
        tab.state = this.view!.state;
      } else tab.state = tr.state;
      tab.version = this.nextVersion();
    }
    if (options.asBase) {
      tab.baseDoc = this.getState(doc.path)!.doc;
      if (doc.diskHash) tab.baseHash = doc.diskHash;
      tab.format = { eol: decoded.eol, bom: decoded.bom, saveEol: decoded.saveEol };
    }
    this.updateDirty(tab, true);
    if (change) this.notify('changed', tab.path, tab.version);
    return true;
  }

  /**
   * "Keep mine": adopt the disk revision as the new base (hash + text) without
   * touching the buffer, so the next save overwrites it deliberately.
   */
  rebase(path: string, disk: Pick<DocumentSnapshot, 'text' | 'diskHash'> & Partial<Pick<DocumentSnapshot, 'eol' | 'bom'>>): void {
    const tab = this.tabs.get(path);
    if (!tab) return;
    const hint: { eol?: Eol; bom?: boolean } = {};
    if (disk.eol) hint.eol = disk.eol;
    if (disk.bom !== undefined) hint.bom = disk.bom;
    const decoded = decodeText(disk.text, hint);
    tab.baseDoc = Text.of(decoded.text.split('\n'));
    tab.baseHash = disk.diskHash;
    this.updateDirty(tab, true);
  }

  /* ---------- internals ---------- */

  private activeTab(): TabRecord | null {
    return this.activePath ? (this.tabs.get(this.activePath) ?? null) : null;
  }

  private captureActive(): void {
    const tab = this.activeTab();
    if (!tab || !this.view) return;
    tab.state = this.view.state;
    tab.scroll = this.view.scrollSnapshot();
  }

  private showInView(tab: TabRecord): void {
    if (!this.view) return;
    this.view.setState(tab.state);
    if (tab.scroll) this.view.dispatch({ effects: tab.scroll });
  }

  private updateDirty(tab: TabRecord, forceEmit = false): void {
    const doc = tab.path === this.activePath && this.view ? this.view.state.doc : tab.state.doc;
    const dirty = !doc.eq(tab.baseDoc);
    if (dirty !== tab.dirty || forceEmit) {
      tab.dirty = dirty;
      this.emit();
    }
  }
}
