import type { DiagnosticSeverity, Range } from '@/lib/api-contract';

/**
 * Problems panel model (FR-09): build diagnostics + LSP diagnostics merged,
 * filtered and marked stale. The two sources stay separate: a new build
 * replaces the build list only; LSP diagnostics are never touched by builds.
 */

export const PROBLEM_SOURCES = { BUILD: 'build', LSP: 'lsp' } as const;
export type ProblemSource = (typeof PROBLEM_SOURCES)[keyof typeof PROBLEM_SOURCES];

export const SEVERITIES = { ERROR: 'error', WARNING: 'warning', INFO: 'info', HINT: 'hint' } as const;

/** Structural input accepted from both `GET P/diagnostics` and the LSP store. */
export interface DiagnosticInput {
  source: ProblemSource;
  message: string;
  severity: DiagnosticSeverity;
  path?: string | null | undefined;
  range?: Range | null | undefined;
  stale?: boolean | undefined;
  buildId?: string | null | undefined;
  tool?: string | null | undefined;
}

export interface Problem {
  id: string;
  source: ProblemSource;
  severity: DiagnosticSeverity;
  message: string;
  path: string | null;
  range: Range | null;
  stale: boolean;
  /** Why it is stale, for the badge tooltip. */
  staleReason: 'changed' | 'dirty' | null;
  tool: string | null;
}

const SEVERITY_RANK: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2, hint: 3 };

export interface MergeInput {
  build: readonly DiagnosticInput[];
  /** LSP diagnostics grouped by path (e.g. `useLspDiagnostics(projectId).values()`). */
  lsp: Iterable<readonly DiagnosticInput[]>;
  /** Paths with unsaved buffers: build line numbers there may have moved. */
  dirtyPaths?: ReadonlySet<string>;
}

function flatten(lsp: MergeInput['lsp']): DiagnosticInput[] {
  const out: DiagnosticInput[] = [];
  for (const list of lsp) out.push(...list);
  return out;
}

function toProblem(d: DiagnosticInput, index: number, dirtyPaths: ReadonlySet<string>): Problem {
  const path = d.path ?? null;
  const range = d.range ?? null;
  const changed = d.stale === true;
  // A build position in a buffer with unsaved edits may point at the wrong line.
  const dirty = d.source === PROBLEM_SOURCES.BUILD && path !== null && dirtyPaths.has(path);
  const line = range ? range.start.line : -1;
  return {
    id: `${d.source}:${path ?? ''}:${line}:${index}`,
    source: d.source,
    severity: d.severity,
    message: d.message,
    path,
    range,
    stale: changed || dirty,
    staleReason: changed ? 'changed' : dirty ? 'dirty' : null,
    tool: d.tool ?? null,
  };
}

/** Errors first; within a severity by path and line; problems without a location stay listed (last). */
export function compareProblems(a: Problem, b: Problem): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    Number(a.path === null) - Number(b.path === null) ||
    (a.path ?? '').localeCompare(b.path ?? '') ||
    (a.range?.start.line ?? Number.MAX_SAFE_INTEGER) - (b.range?.start.line ?? Number.MAX_SAFE_INTEGER) ||
    (a.range?.start.character ?? 0) - (b.range?.start.character ?? 0) ||
    a.source.localeCompare(b.source)
  );
}

export function mergeProblems({ build, lsp, dirtyPaths = new Set() }: MergeInput): Problem[] {
  const all = [...build.map((d) => ({ ...d, source: PROBLEM_SOURCES.BUILD })), ...flatten(lsp).map((d) => ({ ...d, source: PROBLEM_SOURCES.LSP }))];
  return all.map((d, i) => toProblem(d, i, dirtyPaths)).sort(compareProblems);
}

/* ---------- filters ---------- */

export const SOURCE_FILTERS = { ALL: 'all', BUILD: 'build', LSP: 'lsp' } as const;
export type SourceFilter = (typeof SOURCE_FILTERS)[keyof typeof SOURCE_FILTERS];

export interface ProblemFilter {
  source: SourceFilter;
  /** Severities to show; `hint` is folded into `info` in the UI. */
  severities: ReadonlySet<DiagnosticSeverity>;
  currentFileOnly: boolean;
}

export const DEFAULT_FILTER: ProblemFilter = {
  source: SOURCE_FILTERS.ALL,
  severities: new Set<DiagnosticSeverity>(['error', 'warning', 'info', 'hint']),
  currentFileOnly: false,
};

export function filterProblems(problems: readonly Problem[], filter: ProblemFilter, activePath: string | null): Problem[] {
  return problems.filter(
    (p) =>
      (filter.source === SOURCE_FILTERS.ALL || p.source === filter.source) &&
      filter.severities.has(p.severity) &&
      // "Current file" keeps location-less problems out: they belong to no file.
      (!filter.currentFileOnly || (activePath !== null && p.path === activePath)),
  );
}

export interface ProblemCounts {
  error: number;
  warning: number;
  info: number;
  total: number;
}

export function countProblems(problems: readonly Problem[]): ProblemCounts {
  const counts: ProblemCounts = { error: 0, warning: 0, info: 0, total: problems.length };
  for (const p of problems) {
    if (p.severity === 'error') counts.error += 1;
    else if (p.severity === 'warning') counts.warning += 1;
    else counts.info += 1;
  }
  return counts;
}
