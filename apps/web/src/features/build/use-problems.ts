import { useMemo } from 'react';
import { useLspDiagnostics } from '@/features/editor/lib/lsp-diagnostics';
import { useBuildDiagnostics } from './api';
import { mergeProblems, type Problem } from './lib/problems';

export interface ProblemsState {
  problems: Problem[];
  /** The server flagged build diagnostics as older than the sources. */
  buildStale: boolean;
  buildError: unknown;
}

/** Build diagnostics (latest finished build) merged with the editor's LSP diagnostics. */
export function useProblems(projectId: string, dirtyPaths: readonly string[]): ProblemsState {
  const build = useBuildDiagnostics(projectId);
  const lsp = useLspDiagnostics(projectId);
  const dirtyKey = dirtyPaths.join('\u0000');
  const problems = useMemo(
    () => mergeProblems({ build: build.data?.items ?? [], lsp: lsp.values(), dirtyPaths: new Set(dirtyKey ? dirtyKey.split('\u0000') : []) }),
    [build.data, lsp, dirtyKey],
  );
  return { problems, buildStale: build.data?.stale ?? false, buildError: build.error };
}
