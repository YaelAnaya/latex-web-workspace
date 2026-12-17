import { useQueries } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { buildDiagnosticsQueryOptions } from '@/features/build/api';
import { useFilteredProjects } from '@/features/projects/api';
import type { BuildDiagnosticList, Project } from '@/lib/api-contract';

export interface AppProblem {
  id: string;
  severity: 'error' | 'warning';
  message: string;
  raw: string | null;
  path: string | null;
  /** 1-based, as shown to people. */
  line: number | null;
  projectId: string;
  projectName: string;
}

const STALE_MS = 30_000;

/** Errors and warnings of the latest build of every active project (status bar + activity stack). */
export function useAppProblems(): AppProblem[] {
  const projects = useFilteredProjects('active');
  const list = useMemo<Project[]>(() => projects.data ?? [], [projects.data]);
  const combine = useCallback(
    (results: { data?: BuildDiagnosticList }[]) =>
      results.flatMap((r, i) => {
        const project = list[i];
        const data = r.data;
        if (!project || !data) return [];
        return data.items.flatMap((d, j): AppProblem[] =>
          d.severity === 'error' || d.severity === 'warning'
            ? [
                {
                  id: `${project.id}:${data.buildId ?? ''}:${j}`,
                  severity: d.severity,
                  message: d.message,
                  raw: d.raw ?? null,
                  path: d.path ?? null,
                  line: d.range ? d.range.start.line + 1 : null,
                  projectId: project.id,
                  projectName: project.displayName,
                },
              ]
            : [],
        );
      }),
    [list],
  );
  return useQueries({ queries: list.map((p) => ({ ...buildDiagnosticsQueryOptions(p.id), staleTime: STALE_MS })), combine });
}

export function countProblems(problems: readonly AppProblem[]) {
  let error = 0;
  let warning = 0;
  for (const p of problems) {
    if (p.severity === 'error') error++;
    else warning++;
  }
  return { error, warning };
}
