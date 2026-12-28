import { SAVE_OUTCOMES, type DocumentController } from './document-controller';
import type { EditorSession } from './editor-session';

export const AUTO_SAVE = { DELAY_MS: 1000, RETRY_MS: 5000, MAX_RETRY_MS: 60_000 } as const;

export interface AutoSaverOptions {
  session: EditorSession;
  documents: DocumentController;
  /** Paths that must wait for the user (e.g. an unresolved recovery draft). */
  isBlocked?: (path: string) => boolean;
}

/**
 * Saves each buffer once typing pauses, with the same compare-and-swap as a manual save.
 *
 * It never decides for the user: a file with a conflict, mixed line endings (saving rewrites them)
 * or a pending recovery draft stays unsaved until they act. A failed save is announced once and
 * retried with a growing delay.
 */
export class AutoSaver {
  private readonly options: AutoSaverOptions;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Next retry delay per path whose last save failed. */
  private readonly failures = new Map<string, number>();
  private enabled = false;

  constructor(options: AutoSaverOptions) {
    this.options = options;
  }

  /** Follows the session's edits. Returns a disposer. */
  start(): () => void {
    const off = this.options.session.addDocumentListener({
      changed: (path) => {
        // While a save is failing, edits do not bring the retry forward.
        if (!(this.failures.has(path) && this.timers.has(path))) this.schedule(path, AUTO_SAVE.DELAY_MS);
      },
      closed: (path) => this.forget(path),
      renamed: (from, to) => {
        this.forget(from);
        this.schedule(to, AUTO_SAVE.DELAY_MS);
      },
    });
    return () => {
      off();
      this.clear();
    };
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.clear();
    if (enabled) this.resume();
  }

  /** Reconsiders every unsaved buffer (something that blocked them may be gone). */
  resume(): void {
    for (const path of this.options.session.dirtyPaths()) this.schedule(path, AUTO_SAVE.DELAY_MS);
  }

  /** Saves pending edits now: the window loses focus, or the editor closes. */
  flush(): void {
    for (const path of [...this.timers.keys()]) {
      if (!this.failures.has(path)) void this.run(path);
    }
  }

  private schedule(path: string, delay: number): void {
    if (!this.enabled) return;
    clearTimeout(this.timers.get(path));
    this.timers.set(
      path,
      setTimeout(() => void this.run(path), delay),
    );
  }

  private async run(path: string): Promise<void> {
    clearTimeout(this.timers.get(path));
    this.timers.delete(path);
    const { session, documents, isBlocked } = this.options;
    if (!this.enabled || !session.isDirty(path) || isBlocked?.(path) || documents.getConflict(path)) return;
    const previous = this.failures.get(path);
    const outcome = await documents.save(path, { quiet: true, quietErrors: previous !== undefined });
    if (outcome !== SAVE_OUTCOMES.FAILED) {
      this.failures.delete(path);
      return;
    }
    if (!session.has(path)) return;
    const delay = previous ?? AUTO_SAVE.RETRY_MS;
    this.failures.set(path, Math.min(delay * 2, AUTO_SAVE.MAX_RETRY_MS));
    this.schedule(path, delay);
  }

  private forget(path: string): void {
    clearTimeout(this.timers.get(path));
    this.timers.delete(path);
    this.failures.delete(path);
  }

  private clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.failures.clear();
  }
}
