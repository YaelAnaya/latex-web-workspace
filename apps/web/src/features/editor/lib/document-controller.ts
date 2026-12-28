import { isApiError } from '@latexws/api-client';
import type { DocumentSnapshot } from '@/lib/api-contract';
import { classifySaveError, SAVE_ERRORS, type SaveDocumentInput, type SaveDocumentResult } from '../api';
import type { EditorSession } from './editor-session';

/**
 * Open / save / external-change orchestration for one project (FR-02,
 * APP_FLOW §3, TRD §3). Pure TypeScript over injected I/O so the conflict
 * state machine is unit-testable.
 *
 * External change (`document.changed` with a hash ≠ the tab's base, or a
 * `412` on save):
 * - tab clean → reload silently (minimal edit, cursor kept);
 * - tab dirty → conflict banner: Reload (discard mine) / Keep mine (adopt the
 *   disk revision as base; the next save overwrites deliberately) / Compare;
 * - a save in flight for that path defers the decision until it settles (our
 *   own save's event then matches the new base hash and is ignored).
 * Nothing is written to disk without a save: the user's, or the `AutoSaver`'s when the project has
 * automatic saving on. Both go through `save` and stop at a conflict.
 */

export const EXTERNAL_DECISIONS = { IGNORE: 'ignore', DEFER: 'defer', RELOAD: 'reload', CONFLICT: 'conflict' } as const;
export type ExternalDecision = (typeof EXTERNAL_DECISIONS)[keyof typeof EXTERNAL_DECISIONS];

export interface TabFacts {
  open: boolean;
  dirty: boolean;
  baseHash: string | null;
  saving: boolean;
}

/** `diskHash: null` = the file was deleted. */
export function decideExternalChange(tab: TabFacts, diskHash: string | null): ExternalDecision {
  if (!tab.open) return EXTERNAL_DECISIONS.IGNORE;
  if (diskHash !== null && diskHash === tab.baseHash) return EXTERNAL_DECISIONS.IGNORE;
  if (tab.saving) return EXTERNAL_DECISIONS.DEFER;
  if (!tab.dirty) return EXTERNAL_DECISIONS.RELOAD;
  return EXTERNAL_DECISIONS.CONFLICT;
}

export const CONFLICT_KINDS = { MODIFIED: 'modified', DELETED: 'deleted' } as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[keyof typeof CONFLICT_KINDS];

export interface DocumentConflict {
  path: string;
  kind: ConflictKind;
  /** Hash on disk when detected (null when deleted / unknown). */
  diskHash: string | null;
  origin: string | null;
  /** How it was detected. */
  source: 'event' | 'save';
}

export interface DocumentControllerSnapshot {
  conflicts: readonly DocumentConflict[];
  saving: readonly string[];
}

export const NOTICES = {
  SAVED: 'saved',
  NOTHING_TO_SAVE: 'nothingToSave',
  READ_ONLY: 'readOnly',
  LEASE: 'lease',
  OFFLINE: 'offline',
  UNSUPPORTED_ENCODING: 'unsupportedEncoding',
  TOO_LARGE: 'tooLarge',
  DIRTY_ELSEWHERE: 'dirtyElsewhere',
  RELOADED: 'reloaded',
  DELETED_CLOSED: 'deletedClosed',
  NO_DEFINITION: 'noDefinition',
  ERROR: 'error',
} as const;
export type NoticeKind = (typeof NOTICES)[keyof typeof NOTICES];

export interface Notice {
  kind: NoticeKind;
  path?: string;
  error?: unknown;
}

export interface DocumentControllerDeps {
  session: EditorSession;
  fetchDocument: (path: string) => Promise<DocumentSnapshot>;
  saveDocument: (input: SaveDocumentInput) => Promise<SaveDocumentResult>;
  /** Lease generation: sent with saves so the matching draft is dropped server-side. */
  getLeaseGeneration: () => string | null;
  notify: (notice: Notice) => void;
  /** After a confirmed save (drafts, LSP didSave, …). */
  onSaved?: (path: string, version: number, result: SaveDocumentResult) => void;
  /** After the user discarded the buffer in favour of disk. */
  onDiscarded?: (path: string, version: number) => void;
  /** A save was refused because this tab lost the lease. */
  onLeaseError?: () => void;
}

export const SAVE_OUTCOMES = {
  SAVED: 'saved',
  CLEAN: 'clean',
  NEEDS_CONFIRMATION: 'needsConfirmation',
  CONFLICT: 'conflict',
  FAILED: 'failed',
  READ_ONLY: 'readOnly',
} as const;
export type SaveOutcome = (typeof SAVE_OUTCOMES)[keyof typeof SAVE_OUTCOMES];

export interface SaveOptions {
  confirmedMixedEol?: boolean;
  quiet?: boolean;
  quietErrors?: boolean;
}

export const OPEN_OUTCOMES = { OPENED: 'opened', ACTIVATED: 'activated', UNSUPPORTED: 'unsupported', FAILED: 'failed' } as const;
export type OpenOutcome = (typeof OPEN_OUTCOMES)[keyof typeof OPEN_OUTCOMES];

interface PendingEvent {
  diskHash: string | null;
  origin: string | null;
}

export class DocumentController {
  private readonly deps: DocumentControllerDeps;
  private readonly conflicts = new Map<string, DocumentConflict>();
  private readonly saving = new Set<string>();
  private readonly inFlight = new Map<string, Promise<SaveOutcome>>();
  private readonly deferred = new Map<string, PendingEvent>();
  /** Paths deleted on disk whose buffer the user kept: next save re-creates. */
  private readonly recreate = new Set<string>();
  private readonly opening = new Map<string, Promise<OpenOutcome>>();
  private snapshot: DocumentControllerSnapshot = { conflicts: [], saving: [] };
  private readonly listeners = new Set<() => void>();

  constructor(deps: DocumentControllerDeps) {
    this.deps = deps;
  }

  /* ---------- external store ---------- */

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): DocumentControllerSnapshot => this.snapshot;

  private emit(): void {
    this.snapshot = { conflicts: [...this.conflicts.values()], saving: [...this.saving] };
    for (const listener of [...this.listeners]) listener();
  }

  getConflict(path: string): DocumentConflict | null {
    return this.conflicts.get(path) ?? null;
  }

  isSaving(path: string): boolean {
    return this.saving.has(path);
  }

  /* ---------- open ---------- */

  /** Opens (or focuses) a text document. Concurrent opens of one path share a request. */
  open(path: string, options: { activate?: boolean } = {}): Promise<OpenOutcome> {
    const { session } = this.deps;
    if (session.has(path)) {
      if (options.activate !== false) session.activate(path);
      return Promise.resolve(OPEN_OUTCOMES.ACTIVATED);
    }
    const existing = this.opening.get(path);
    if (existing) return existing;
    const promise = (async (): Promise<OpenOutcome> => {
      try {
        const doc = await this.deps.fetchDocument(path);
        if (!session.has(path)) session.open(doc, options.activate !== false);
        else if (options.activate !== false) session.activate(path);
        return OPEN_OUTCOMES.OPENED;
      } catch (error) {
        if (isApiError(error) && error.code === 'UNSUPPORTED_ENCODING') {
          this.deps.notify({ kind: NOTICES.UNSUPPORTED_ENCODING, path });
          return OPEN_OUTCOMES.UNSUPPORTED;
        }
        if (isApiError(error) && error.status === 413) {
          this.deps.notify({ kind: NOTICES.TOO_LARGE, path });
          return OPEN_OUTCOMES.FAILED;
        }
        this.deps.notify({ kind: NOTICES.ERROR, path, error });
        return OPEN_OUTCOMES.FAILED;
      } finally {
        this.opening.delete(path);
      }
    })();
    this.opening.set(path, promise);
    return promise;
  }

  /* ---------- save ---------- */

  /** `quiet` drops the confirmations; `quietErrors` also drops the failures (a background retry). */
  async save(path: string, options: SaveOptions = {}): Promise<SaveOutcome> {
    // One save per path at a time: wait, then save whatever was typed meanwhile.
    while (this.inFlight.has(path)) await this.inFlight.get(path);
    const run = this.saveNow(path, options);
    this.inFlight.set(path, run);
    try {
      return await run;
    } finally {
      this.inFlight.delete(path);
    }
  }

  private async saveNow(path: string, options: SaveOptions): Promise<SaveOutcome> {
    const { session } = this.deps;
    const notifyError = (notice: Notice) => {
      if (!options.quietErrors) this.deps.notify(notice);
    };
    if (session.isReadOnly()) {
      this.deps.notify({ kind: NOTICES.READ_ONLY, path });
      return SAVE_OUTCOMES.READ_ONLY;
    }
    if (!session.isDirty(path) && !this.recreate.has(path)) {
      if (!options.quiet) this.deps.notify({ kind: NOTICES.NOTHING_TO_SAVE, path });
      return SAVE_OUTCOMES.CLEAN;
    }
    if (this.conflicts.has(path)) return SAVE_OUTCOMES.CONFLICT; // resolve first (banner)
    const request = session.buildSaveRequest(path);
    if (!request) return SAVE_OUTCOMES.FAILED;
    if (request.requiresConfirmation && !options.confirmedMixedEol) return SAVE_OUTCOMES.NEEDS_CONFIRMATION;

    const create = this.recreate.has(path);
    this.saving.add(path);
    this.emit();
    try {
      const result = await this.deps.saveDocument({
        path,
        text: request.lfText,
        eol: request.eol,
        bom: request.bom,
        baseHash: request.baseHash,
        create,
        generation: this.deps.getLeaseGeneration(),
        version: request.version,
      });
      this.recreate.delete(path);
      session.markSaved(path, result.diskHash, request.doc);
      this.deps.onSaved?.(path, request.version, result);
      if (!options.quiet) this.deps.notify({ kind: NOTICES.SAVED, path });
      return SAVE_OUTCOMES.SAVED;
    } catch (error) {
      const classified = classifySaveError(error);
      switch (classified.kind) {
        case SAVE_ERRORS.CONFLICT:
          this.setConflict({
            path,
            kind: classified.currentHash ? CONFLICT_KINDS.MODIFIED : CONFLICT_KINDS.DELETED,
            diskHash: classified.currentHash ?? null,
            origin: null,
            source: 'save',
          });
          return SAVE_OUTCOMES.CONFLICT;
        case SAVE_ERRORS.LEASE:
          notifyError({ kind: NOTICES.LEASE, path, error });
          this.deps.onLeaseError?.();
          return SAVE_OUTCOMES.FAILED;
        case SAVE_ERRORS.EOL:
          return SAVE_OUTCOMES.NEEDS_CONFIRMATION;
        case SAVE_ERRORS.ENCODING:
          notifyError({ kind: NOTICES.UNSUPPORTED_ENCODING, path, error });
          return SAVE_OUTCOMES.FAILED;
        case SAVE_ERRORS.TOO_LARGE:
          notifyError({ kind: NOTICES.TOO_LARGE, path, error });
          return SAVE_OUTCOMES.FAILED;
        case SAVE_ERRORS.OFFLINE:
          notifyError({ kind: NOTICES.OFFLINE, path, error });
          return SAVE_OUTCOMES.FAILED;
        case SAVE_ERRORS.DIRTY:
          notifyError({ kind: NOTICES.DIRTY_ELSEWHERE, path, error });
          return SAVE_OUTCOMES.FAILED;
        default:
          notifyError({ kind: NOTICES.ERROR, path, error });
          return SAVE_OUTCOMES.FAILED;
      }
    } finally {
      this.saving.delete(path);
      this.emit();
      const pending = this.deferred.get(path);
      if (pending) {
        this.deferred.delete(path);
        void this.handleExternalChange({ path, diskHash: pending.diskHash, origin: pending.origin });
      }
    }
  }

  /** Saves every dirty tab sequentially; returns paths that did not save. */
  async saveAll(): Promise<string[]> {
    const failed: string[] = [];
    const dirty = this.deps.session.dirtyPaths();
    if (dirty.length === 0) {
      this.deps.notify({ kind: NOTICES.NOTHING_TO_SAVE });
      return failed;
    }
    for (const path of dirty) {
      const outcome = await this.save(path, { quiet: true });
      if (outcome !== SAVE_OUTCOMES.SAVED && outcome !== SAVE_OUTCOMES.CLEAN) failed.push(path);
    }
    if (failed.length === 0) this.deps.notify({ kind: NOTICES.SAVED });
    return failed;
  }

  /* ---------- external changes ---------- */

  private facts(path: string): TabFacts {
    const { session } = this.deps;
    return { open: session.has(path), dirty: session.isDirty(path), baseHash: session.getBaseHash(path), saving: this.saving.has(path) };
  }

  /** `document.changed` (or `file.created` over an open path) from the events stream. */
  async handleExternalChange(event: { path: string; diskHash: string | null; origin?: string | null }): Promise<ExternalDecision> {
    const decision = decideExternalChange(this.facts(event.path), event.diskHash);
    const origin = event.origin ?? null;
    switch (decision) {
      case EXTERNAL_DECISIONS.IGNORE:
        return decision;
      case EXTERNAL_DECISIONS.DEFER:
        this.deferred.set(event.path, { diskHash: event.diskHash, origin });
        return decision;
      case EXTERNAL_DECISIONS.CONFLICT:
        this.setConflict({
          path: event.path,
          kind: event.diskHash === null ? CONFLICT_KINDS.DELETED : CONFLICT_KINDS.MODIFIED,
          diskHash: event.diskHash,
          origin,
          source: 'event',
        });
        return decision;
      case EXTERNAL_DECISIONS.RELOAD:
        if (event.diskHash === null) {
          // Clean tab of a deleted file: nothing to lose; close it.
          this.deps.session.close(event.path, true);
          this.clearConflict(event.path);
          this.deps.notify({ kind: NOTICES.DELETED_CLOSED, path: event.path });
          return decision;
        }
        return this.reloadClean(event.path, origin);
    }
  }

  private async reloadClean(path: string, origin: string | null): Promise<ExternalDecision> {
    let doc: DocumentSnapshot;
    try {
      doc = await this.deps.fetchDocument(path);
    } catch (error) {
      if (isApiError(error) && error.status === 404) return this.handleExternalChange({ path, diskHash: null, origin });
      this.deps.notify({ kind: NOTICES.ERROR, path, error });
      return EXTERNAL_DECISIONS.IGNORE;
    }
    const facts = this.facts(path);
    if (!facts.open) return EXTERNAL_DECISIONS.IGNORE;
    if (facts.dirty) {
      // The user typed while we were fetching: keep their text, raise the conflict.
      this.setConflict({ path, kind: CONFLICT_KINDS.MODIFIED, diskHash: doc.diskHash, origin, source: 'event' });
      return EXTERNAL_DECISIONS.CONFLICT;
    }
    this.deps.session.reloadClean(doc);
    this.clearConflict(path);
    this.deps.notify({ kind: NOTICES.RELOADED, path });
    return EXTERNAL_DECISIONS.RELOAD;
  }

  /** `file.deleted` for a file or a directory (affects every open path below it). */
  handleDeleted(path: string, origin?: string | null): void {
    for (const open of this.deps.session.paths()) {
      if (open === path || open.startsWith(`${path}/`)) void this.handleExternalChange({ path: open, diskHash: null, origin: origin ?? null });
    }
  }

  /** `file.renamed`: tabs (and conflicts) follow the file. */
  handleRenamed(from: string, to: string): void {
    const { session } = this.deps;
    for (const open of session.paths()) {
      if (open !== from && !open.startsWith(`${from}/`)) continue;
      const target = to + open.slice(from.length);
      if (session.renamePath(open, target)) {
        const conflict = this.conflicts.get(open);
        if (conflict) {
          this.conflicts.delete(open);
          this.conflicts.set(target, { ...conflict, path: target });
        }
        if (this.recreate.delete(open)) this.recreate.add(target);
      }
    }
    this.emit();
  }

  /* ---------- conflict resolution ---------- */

  private setConflict(conflict: DocumentConflict): void {
    this.conflicts.set(conflict.path, conflict);
    this.emit();
  }

  private clearConflict(path: string): void {
    if (this.conflicts.delete(path)) this.emit();
  }

  /** Reload: discard the buffer and take the disk revision. */
  async resolveReload(path: string): Promise<boolean> {
    const { session } = this.deps;
    const conflict = this.conflicts.get(path);
    if (conflict?.kind === CONFLICT_KINDS.DELETED) {
      const version = session.getVersion(path) ?? 0;
      session.close(path, true);
      this.recreate.delete(path);
      this.clearConflict(path);
      this.deps.onDiscarded?.(path, version);
      return true;
    }
    try {
      const doc = await this.deps.fetchDocument(path);
      session.replaceContent(doc, { asBase: true });
      this.recreate.delete(path);
      this.clearConflict(path);
      this.deps.onDiscarded?.(path, session.getVersion(path) ?? 0);
      return true;
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        this.setConflict({ path, kind: CONFLICT_KINDS.DELETED, diskHash: null, origin: null, source: 'event' });
        return false;
      }
      this.deps.notify({ kind: NOTICES.ERROR, path, error });
      return false;
    }
  }

  /**
   * Keep mine: the buffer stays (dirty); its base becomes the current disk
   * revision so the next explicit save overwrites it (or re-creates a deleted file).
   */
  async resolveKeepMine(path: string): Promise<boolean> {
    const { session } = this.deps;
    try {
      const doc = await this.deps.fetchDocument(path);
      session.rebase(path, doc);
      this.recreate.delete(path);
    } catch (error) {
      if (!(isApiError(error) && error.status === 404)) {
        this.deps.notify({ kind: NOTICES.ERROR, path, error });
        return false;
      }
      this.recreate.add(path);
      session.rebase(path, { text: '', diskHash: '' });
    }
    this.clearConflict(path);
    return true;
  }

  /** Disk side for the compare dialog (null = deleted). */
  async loadDisk(path: string): Promise<DocumentSnapshot | null> {
    try {
      return await this.deps.fetchDocument(path);
    } catch (error) {
      if (isApiError(error) && error.status === 404) return null;
      throw error;
    }
  }
}
