import { setDiagnostics } from '@codemirror/lint';
import type { Diagnostic } from '@/lib/api-contract';
import type { EditorSession } from './editor-session';
import { toCmDiagnostics } from './lsp-adapter';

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
    this.apply(path);
  }

  /** Replaces every path of one source (e.g. a new build). */
  replaceAll(source: DiagnosticSourceId, byPath: ReadonlyMap<string, readonly Diagnostic[]>): void {
    const previous = this.bySource.get(source) ?? new Map<string, readonly Diagnostic[]>();
    this.bySource.set(source, new Map(byPath));
    for (const path of new Set([...previous.keys(), ...byPath.keys()])) this.apply(path);
  }

  private apply(path: string): void {
    if (!this.session.has(path)) return;
    const all: Diagnostic[] = [];
    for (const map of this.bySource.values()) all.push(...(map.get(path) ?? []));
    this.session.applyToTab(path, (state) => setDiagnostics(state, toCmDiagnostics(state, all)));
  }

  dispose(): void {
    this.unsubscribe();
  }
}
