import { useSyncExternalStore } from 'react';
import type { Diagnostic } from '@/lib/api-contract';

/**
 * LSP diagnostics per project, keyed by project-relative path (FR-05).
 *
 * The LSP client writes here when the server pushes `diagnostics`; the
 * editor (CodeMirror lint) and the "Problems" panel read from here. Build
 * diagnostics are a separate source and are NOT stored here.
 *
 * Public API (stable, consumed by features/build):
 *   useLspDiagnostics(projectId): ReadonlyMap<path, Diagnostic[]>
 *   getLspDiagnostics(projectId), subscribeLspDiagnostics(projectId, listener)
 *
 * Every write replaces the Map instance, so the hook re-renders only on change.
 * Every diagnostic has `source: 'lsp'`; `stale: true` means it was computed for
 * an older buffer version (or the connection is gone) and should be badged.
 */

export type LspDiagnosticsMap = ReadonlyMap<string, readonly Diagnostic[]>;

const EMPTY: LspDiagnosticsMap = new Map();

interface ProjectEntry {
  map: LspDiagnosticsMap;
  listeners: Set<() => void>;
}

const projects = new Map<string, ProjectEntry>();

function entryFor(projectId: string): ProjectEntry {
  let entry = projects.get(projectId);
  if (!entry) {
    entry = { map: EMPTY, listeners: new Set() };
    projects.set(projectId, entry);
  }
  return entry;
}

function commit(projectId: string, map: LspDiagnosticsMap): void {
  const entry = entryFor(projectId);
  entry.map = map;
  for (const listener of [...entry.listeners]) listener();
}

export function getLspDiagnostics(projectId: string): LspDiagnosticsMap {
  return projects.get(projectId)?.map ?? EMPTY;
}

export function subscribeLspDiagnostics(projectId: string, listener: () => void): () => void {
  const entry = entryFor(projectId);
  entry.listeners.add(listener);
  return () => entry.listeners.delete(listener);
}

/** Replaces the diagnostics of one path (empty list removes the path). */
export function setLspDiagnostics(projectId: string, path: string, diagnostics: readonly Diagnostic[]): void {
  const current = getLspDiagnostics(projectId);
  if (diagnostics.length === 0 && !current.has(path)) return;
  const next = new Map(current);
  if (diagnostics.length === 0) next.delete(path);
  else next.set(path, diagnostics);
  commit(projectId, next);
}

/** Marks diagnostics stale (one path, or all when `path` is omitted), e.g. on disconnect or edit. */
export function markLspDiagnosticsStale(projectId: string, path?: string): void {
  const current = getLspDiagnostics(projectId);
  let changed = false;
  const next = new Map<string, readonly Diagnostic[]>();
  for (const [p, list] of current) {
    if (path !== undefined && p !== path) {
      next.set(p, list);
      continue;
    }
    if (list.every((d) => d.stale)) {
      next.set(p, list);
      continue;
    }
    changed = true;
    next.set(
      p,
      list.map((d) => ({ ...d, stale: true })),
    );
  }
  if (changed) commit(projectId, next);
}

export function clearLspDiagnostics(projectId: string, path?: string): void {
  const current = getLspDiagnostics(projectId);
  if (path === undefined) {
    if (current.size > 0) commit(projectId, EMPTY);
    return;
  }
  if (!current.has(path)) return;
  const next = new Map(current);
  next.delete(path);
  commit(projectId, next);
}

/** All LSP diagnostics of a project, by path. */
export function useLspDiagnostics(projectId: string): LspDiagnosticsMap {
  return useSyncExternalStore(
    (listener) => subscribeLspDiagnostics(projectId, listener),
    () => getLspDiagnostics(projectId),
    () => EMPTY,
  );
}
