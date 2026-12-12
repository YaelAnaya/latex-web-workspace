import type { GitStatus } from '@/lib/api-contract';

export const GIT_SECTION = {
  CONFLICTED: 'conflicted',
  STAGED: 'staged',
  UNSTAGED: 'unstaged',
  UNTRACKED: 'untracked',
} as const;
export type GitSection = (typeof GIT_SECTION)[keyof typeof GIT_SECTION];

/** Display order: conflicts first, then what will be committed, then what will not. */
export const GIT_SECTION_ORDER: readonly GitSection[] = [
  GIT_SECTION.CONFLICTED,
  GIT_SECTION.STAGED,
  GIT_SECTION.UNSTAGED,
  GIT_SECTION.UNTRACKED,
];

export interface GitRow {
  /** Unique within the whole status (a path may be both staged and unstaged). */
  key: string;
  section: GitSection;
  path: string;
  /** Directory part including the trailing slash ('' at the root). */
  dir: string;
  name: string;
  /** Change kind, or conflict kind for the conflicted section. */
  kind: string;
  origPath: string | null;
  submodule: boolean;
  /** The editor has unsaved changes for this path: Git only sees the disk. */
  dirty: boolean;
}

export interface GitRowGroup {
  section: GitSection;
  rows: GitRow[];
  count: number;
}

export interface GroupedStatus {
  groups: GitRowGroup[];
  total: number;
  dirtyCount: number;
}

export function splitPath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? { dir: '', name: path } : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

const KIND_LETTERS: Record<string, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typeChanged: 'T',
  untracked: 'U',
};

/** One-letter badge for a change kind; conflicts use `!`. */
export function kindLetter(section: GitSection, kind: string): string {
  if (section === GIT_SECTION.CONFLICTED) return '!';
  return KIND_LETTERS[kind] ?? '?';
}

interface RowInput {
  path: string;
  kind: string;
  origPath?: string | null | undefined;
  submodule?: boolean | undefined;
}

function toRows(section: GitSection, items: readonly RowInput[], dirty: ReadonlySet<string>): GitRow[] {
  return items.map((item) => {
    const { dir, name } = splitPath(item.path);
    return {
      key: `${section}:${item.path}`,
      section,
      path: item.path,
      dir,
      name,
      kind: item.kind,
      origPath: item.origPath ?? null,
      submodule: item.submodule ?? false,
      dirty: dirty.has(item.path) || (item.origPath != null && dirty.has(item.origPath)),
    };
  });
}

/**
 * Paths with unsaved changes that Git cannot see. The editor's own buffers are the source of truth
 * (live: they change on every keystroke/save, while `status.dirtyPaths` is only as fresh as the last
 * status fetch). When this tab is read-only (another tab holds the editing lease) it has no
 * buffers of its own to speak for, so the server's report of the lease holder's buffers is added.
 */
export function effectiveDirtyPaths(local: readonly string[], server: readonly string[] | undefined, readOnly: boolean): string[] {
  return readOnly ? [...new Set([...local, ...(server ?? [])])] : [...local];
}

/**
 * Groups a status into the four panel sections (always all four, in display order) with counts.
 * `dirtyPaths` overrides the (possibly stale) `status.dirtyPaths` with the live editor state.
 */
export function groupGitStatus(status: GitStatus, dirtyPaths?: readonly string[]): GroupedStatus {
  const dirty = new Set(dirtyPaths ?? status.dirtyPaths ?? []);
  const bySection: Record<GitSection, GitRow[]> = {
    conflicted: toRows(GIT_SECTION.CONFLICTED, status.conflicted ?? [], dirty),
    staged: toRows(GIT_SECTION.STAGED, status.staged ?? [], dirty),
    unstaged: toRows(GIT_SECTION.UNSTAGED, status.unstaged ?? [], dirty),
    untracked: toRows(GIT_SECTION.UNTRACKED, status.untracked ?? [], dirty),
  };
  const groups = GIT_SECTION_ORDER.map((section) => ({ section, rows: bySection[section], count: bySection[section].length }));
  const paths = new Set<string>();
  for (const group of groups) for (const row of group.rows) paths.add(row.path);
  return {
    groups,
    total: groups.reduce((sum, g) => sum + g.count, 0),
    dirtyCount: [...paths].filter((p) => dirty.has(p)).length,
  };
}

/** Paths to send to unstage for a row: a rename also needs its old path so the deletion is unstaged too. */
export function unstagePathsFor(row: GitRow): string[] {
  return row.kind === 'renamed' && row.origPath ? [row.path, row.origPath] : [row.path];
}

export interface BranchLabel {
  kind: 'branch' | 'detached' | 'none';
  /** Branch name, or the short HEAD id when detached. */
  name: string | null;
}

export function branchLabel(status: Pick<GitStatus, 'branch' | 'head' | 'detached'>): BranchLabel {
  if (status.detached) return { kind: 'detached', name: status.head ? status.head.slice(0, 7) : null };
  if (status.branch) return { kind: 'branch', name: status.branch };
  return { kind: 'none', name: null };
}
