import { forEachDiagnostic, setDiagnostics } from '@codemirror/lint';
import type { Diagnostic } from '@/lib/api-contract';
import type { EditorSession } from './editor-session';
import { toCmDiagnostics, type EditorCmDiagnostic } from './lsp-adapter';

/**
 * Merges diagnostics from independent sources (LSP, build) into the single
 * `@codemirror/lint` set of each tab, so one source never wipes the other.
 *
 *   const diagnostics = new EditorDiagnostics(session);
 *   diagnostics.set('build', 'chapters/intro.tex', [...]);
 *   diagnostics.set('lsp', 'main.tex', [...]);
 *
 * Diagnostics for paths without an open tab are kept and applied when the
 * tab opens.
 *
 * Positions: when one source updates, the other source's diagnostics keep the
 * ranges CodeMirror has mapped through the edits made since they were applied
 * (a build's line 8 follows its text to line 9 after a line is inserted
 * above), instead of being re-placed at their stored server positions. A
 * source is re-placed from its stored positions only when it is replaced or
 * the tab (re)opens.
 */
export const DIAGNOSTIC_SOURCES = { LSP: 'lsp', BUILD: 'build' } as const;
export type DiagnosticSourceId = (typeof DIAGNOSTIC_SOURCES)[keyof typeof DIAGNOSTIC_SOURCES];

export class EditorDiagnostics {
  private readonly bySource = new Map<DiagnosticSourceId, Map<string, readonly Diagnostic[]>>();
  private readonly session: EditorSession;
  private readonly unsubscribe: () => void;

  constructor(session: EditorSession) {
    this.session = session;
    this.unsubscribe = session.addDocumentListener({
      opened: (path) => this.apply(path),
      renamed: (_from, to) => this.apply(to),
    });
  }

  /** Replaces the diagnostics of one source for one path. */
  set(source: DiagnosticSourceId, path: string, diagnostics: readonly Diagnostic[]): void {
    let map = this.bySource.get(source);
    if (!map) {
      map = new Map();
      this.bySource.set(source, map);
    }
    if (diagnostics.length === 0) map.delete(path);
    else map.set(path, diagnostics);
    this.apply(path, source);
  }

  /** Replaces every path of one source (e.g. a new build). */
  replaceAll(source: DiagnosticSourceId, byPath: ReadonlyMap<string, readonly Diagnostic[]>): void {
    const previous = this.bySource.get(source) ?? new Map<string, readonly Diagnostic[]>();
    this.bySource.set(source, new Map(byPath));
    for (const path of new Set([...previous.keys(), ...byPath.keys()])) this.apply(path, source);
  }

  /** `fresh`: the source whose stored positions are applied; the others keep their mapped ranges. Omitted = all fresh. */
  private apply(path: string, fresh?: DiagnosticSourceId): void {
    if (!this.session.has(path)) return;
    this.session.applyToTab(path, (state) => {
      const stored: Diagnostic[] = [];
      for (const [source, map] of this.bySource) if (fresh === undefined || source === fresh) stored.push(...(map.get(path) ?? []));
      const carried: EditorCmDiagnostic[] = [];
      if (fresh !== undefined) {
        forEachDiagnostic(state, (d: EditorCmDiagnostic, from, to) => {
          if (d.meta && d.meta.origin !== fresh && this.bySource.get(d.meta.origin)?.has(path)) carried.push({ ...d, from, to });
        });
      }
      return setDiagnostics(state, [...toCmDiagnostics(state, stored), ...carried]);
    });
  }

  dispose(): void {
    this.unsubscribe();
  }
}
