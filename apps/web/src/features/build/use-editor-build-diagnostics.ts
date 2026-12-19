import { useEffect } from 'react';
import type { EditorDiagnostics } from '@/features/editor/lib/editor-diagnostics';
import type { Diagnostic } from '@/lib/api-contract';
import { useBuildDiagnostics } from './api';

/**
 * Feeds the latest build's diagnostics into the editor (squiggles, gutter icons, problem card) next
 * to the LSP's: each new build replaces the build set only. Problems without a file stay in the
 * Problems panel and the location-less banner.
 */
export function useEditorBuildDiagnostics(projectId: string, diagnostics: EditorDiagnostics): void {
  const { data } = useBuildDiagnostics(projectId);
  useEffect(() => {
    const byPath = new Map<string, Diagnostic[]>();
    for (const d of data?.items ?? []) {
      if (!d.path) continue;
      const item: Diagnostic = { source: 'build', message: d.message, severity: d.severity, path: d.path, stale: d.stale, tool: d.tool ?? null, raw: d.raw ?? null };
      if (d.range) item.range = d.range;
      if (d.buildId) item.buildId = d.buildId;
      byPath.set(d.path, [...(byPath.get(d.path) ?? []), item]);
    }
    diagnostics.replaceAll('build', byPath);
  }, [data, diagnostics]);
}
