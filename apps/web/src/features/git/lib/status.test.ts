import { describe, expect, it } from 'vitest';
import type { GitStatus } from '@/lib/api-contract';
import { branchLabel, effectiveDirtyPaths, groupGitStatus, kindLetter, splitPath, unstagePathsFor, GIT_SECTION } from './status';

const base: GitStatus = {
  repository: true,
  parentRepository: false,
  branch: 'main',
  head: 'abcdef1234567890',
  detached: false,
  initial: false,
  operation: null,
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
  truncated: false,
  statusToken: 'tok',
  canCommit: false,
  blockedReason: null,
  dirtyPaths: [],
  identity: null,
};

describe('groupGitStatus', () => {
  it('returns the four sections in display order with counts', () => {
    const grouped = groupGitStatus({
      ...base,
      staged: [{ path: 'a.tex', kind: 'modified', submodule: false }],
      unstaged: [
        { path: 'a.tex', kind: 'modified', submodule: false },
        { path: 'chapters/b.tex', kind: 'deleted', submodule: false },
      ],
      untracked: [{ path: 'new.bib', kind: 'untracked', submodule: false }],
      conflicted: [{ path: 'c.tex', kind: 'bothModified' }],
    });
    expect(grouped.groups.map((g) => [g.section, g.count])).toEqual([
      ['conflicted', 1],
      ['staged', 1],
      ['unstaged', 2],
      ['untracked', 1],
    ]);
    expect(grouped.total).toBe(5);
  });

  it('gives a path that is both staged and unstaged distinct row keys', () => {
    const grouped = groupGitStatus({
      ...base,
      staged: [{ path: 'a.tex', kind: 'modified', submodule: false }],
      unstaged: [{ path: 'a.tex', kind: 'modified', submodule: false }],
    });
    const keys = grouped.groups.flatMap((g) => g.rows.map((r) => r.key));
    expect(new Set(keys).size).toBe(2);
  });

  it('flags rows whose path has unsaved editor changes and counts each path once', () => {
    const grouped = groupGitStatus({
      ...base,
      dirtyPaths: ['a.tex'],
      staged: [{ path: 'a.tex', kind: 'modified', submodule: false }],
      unstaged: [
        { path: 'a.tex', kind: 'modified', submodule: false },
        { path: 'b.tex', kind: 'modified', submodule: false },
      ],
    });
    const rows = grouped.groups.flatMap((g) => g.rows);
    expect(rows.filter((r) => r.dirty).map((r) => r.key)).toEqual(['staged:a.tex', 'unstaged:a.tex']);
    expect(grouped.dirtyCount).toBe(1);
  });

  it('splits directory and name and keeps rename origins', () => {
    const grouped = groupGitStatus({
      ...base,
      staged: [{ path: 'chapters/new name.tex', origPath: 'chapters/old.tex', kind: 'renamed', submodule: false }],
    });
    const row = grouped.groups.find((g) => g.section === GIT_SECTION.STAGED)!.rows[0]!;
    expect(row).toMatchObject({ dir: 'chapters/', name: 'new name.tex', origPath: 'chapters/old.tex' });
  });

  it('tolerates omitted lists', () => {
    const { staged: _s, unstaged: _u, untracked: _t, conflicted: _c, dirtyPaths: _d, ...rest } = base;
    expect(groupGitStatus(rest as GitStatus).total).toBe(0);
  });
});

describe('helpers', () => {
  it('splitPath handles root files', () => {
    expect(splitPath('main.tex')).toEqual({ dir: '', name: 'main.tex' });
    expect(splitPath('a/b/c.tex')).toEqual({ dir: 'a/b/', name: 'c.tex' });
  });

  it('maps kinds to badge letters', () => {
    expect(kindLetter('staged', 'added')).toBe('A');
    expect(kindLetter('unstaged', 'modified')).toBe('M');
    expect(kindLetter('unstaged', 'deleted')).toBe('D');
    expect(kindLetter('staged', 'renamed')).toBe('R');
    expect(kindLetter('staged', 'copied')).toBe('C');
    expect(kindLetter('unstaged', 'typeChanged')).toBe('T');
    expect(kindLetter('untracked', 'untracked')).toBe('U');
    expect(kindLetter('conflicted', 'bothModified')).toBe('!');
  });

  it('unstages both sides of a rename', () => {
    const row = groupGitStatus({ ...base, staged: [{ path: 'n.tex', origPath: 'o.tex', kind: 'renamed', submodule: false }] }).groups[1]!.rows[0]!;
    expect(unstagePathsFor(row)).toEqual(['n.tex', 'o.tex']);
  });

  it('labels branch, detached head and no branch', () => {
    expect(branchLabel(base)).toEqual({ kind: 'branch', name: 'main' });
    expect(branchLabel({ ...base, branch: null, detached: true })).toEqual({ kind: 'detached', name: 'abcdef1' });
    expect(branchLabel({ ...base, branch: null, head: null })).toEqual({ kind: 'none', name: null });
  });

  it('the live editor paths override the (stale) server dirtyPaths when grouping', () => {
    const status: GitStatus = { ...base, unstaged: [{ path: 'a.tex', kind: 'modified', submodule: false }], dirtyPaths: ['a.tex'] };
    expect(groupGitStatus(status).dirtyCount).toBe(1); // server value when no override
    expect(groupGitStatus(status, []).dirtyCount).toBe(0); // buffer saved since the last fetch
    expect(groupGitStatus({ ...status, dirtyPaths: [] }, ['a.tex']).groups[2]!.rows[0]!.dirty).toBe(true); // buffer edited since the last fetch
  });

  it('effectiveDirtyPaths: own buffers when writer; adds the lease holder\'s paths when read-only', () => {
    expect(effectiveDirtyPaths(['a.tex'], ['b.tex'], false)).toEqual(['a.tex']);
    expect(effectiveDirtyPaths([], ['b.tex'], true)).toEqual(['b.tex']);
    expect(effectiveDirtyPaths(['a.tex'], ['a.tex', 'b.tex'], true)).toEqual(['a.tex', 'b.tex']);
    expect(effectiveDirtyPaths([], undefined, true)).toEqual([]);
  });
});
