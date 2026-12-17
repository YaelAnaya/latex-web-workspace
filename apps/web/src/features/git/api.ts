import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { GitCommitRequest, GitCommitResult, GitDiff, GitIdentity, GitLog, GitStatus } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { EVENT_TYPES, useProjectEvents, useProjectResync } from '@/features/editor-shell/lib/events';
import { isDefinitiveGitError } from './lib/errors';

const LOG_LIMIT = 50;
const STATUS_STALE_MS = 15_000;

/* ---------- queries ---------- */

/**
 * GET P/git/status. 4xx (untrusted project, unsafe config) and GIT_UNAVAILABLE are
 * definitive: never retried, so an untrusted project costs one request.
 */
export function gitStatusQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).gitStatus(),
    queryFn: async ({ signal }): Promise<GitStatus> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/git/status', { params: { path: { projectId } }, signal });
      return data!;
    },
    staleTime: STATUS_STALE_MS,
    retry: (failureCount, error) => !isDefinitiveGitError(error) && failureCount < 2,
  });
}

export function useGitStatus(projectId: string, enabled = true) {
  return useQuery({ ...gitStatusQueryOptions(projectId), enabled });
}

/** GET P/git/diff for one path (index vs HEAD when `staged`, worktree vs index otherwise). */
export function useGitDiff(projectId: string, path: string | null, staged: boolean) {
  return useQuery({
    queryKey: queryKeys.project(projectId).gitDiff(path ?? '', staged),
    queryFn: async ({ signal }): Promise<GitDiff> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/git/diff', {
        params: { path: { projectId }, query: { path: path!, staged } },
        signal,
      });
      return data!;
    },
    enabled: path !== null,
    retry: (failureCount, error) => !isDefinitiveGitError(error) && failureCount < 1,
  });
}

/** GET P/git/log (most recent commits; only fetched while the history section is open). */
export function useGitLog(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.project(projectId).gitLog(),
    queryFn: async ({ signal }): Promise<GitLog> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/git/log', {
        params: { path: { projectId }, query: { limit: LOG_LIMIT } },
        signal,
      });
      return data!;
    },
    enabled,
    retry: (failureCount, error) => !isDefinitiveGitError(error) && failureCount < 1,
  });
}

/** GET /api/v1/git/identity: the app-wide commit identity. */
export function useGitIdentity(enabled = true) {
  return useQuery({
    queryKey: queryKeys.gitIdentity(),
    queryFn: async ({ signal }): Promise<GitIdentity | null> => {
      const { data } = await api.typed.GET('/api/v1/git/identity', { signal });
      return data!.identity;
    },
    enabled,
  });
}

/* ---------- cache helpers ---------- */

function setStatus(queryClient: QueryClient, projectId: string, status: GitStatus): void {
  queryClient.setQueryData(queryKeys.project(projectId).gitStatus(), status);
  // Staged/unstaged content moved: cached diffs are stale.
  void queryClient.invalidateQueries({ queryKey: [...queryKeys.project(projectId).git(), 'diff'] });
}

function refetchStatus(queryClient: QueryClient, projectId: string): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).gitStatus() });
}

/* ---------- mutations ---------- */

/** POST P/git/init. */
export function useGitInit(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'git', 'init'],
    mutationFn: async (): Promise<GitStatus> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/git/init', { params: { path: { projectId } } });
      return data!;
    },
    onSuccess: (status) => {
      setStatus(queryClient, projectId, status);
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).gitLog() });
    },
    onError: () => refetchStatus(queryClient, projectId),
  });
}

/** POST P/git/stage `{paths}`. Stages what is on disk, not unsaved buffers. */
export function useGitStage(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'git', 'stage'],
    mutationFn: async (paths: string[]): Promise<GitStatus> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/git/stage', {
        params: { path: { projectId } },
        body: { paths },
      });
      return data!;
    },
    onSuccess: (status) => setStatus(queryClient, projectId, status),
    onError: () => refetchStatus(queryClient, projectId),
  });
}

/** POST P/git/unstage `{paths}`. The working tree is never touched. */
export function useGitUnstage(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'git', 'unstage'],
    mutationFn: async (paths: string[]): Promise<GitStatus> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/git/unstage', {
        params: { path: { projectId } },
        body: { paths },
      });
      return data!;
    },
    onSuccess: (status) => setStatus(queryClient, projectId, status),
    onError: () => refetchStatus(queryClient, projectId),
  });
}

/**
 * POST P/git/commit. `expectedStatusToken` must be the token of the status the
 * user reviewed; on 409 GIT_STATUS_CHANGED the status is refetched and the
 * caller asks the user to review again.
 */
export function useGitCommit(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'git', 'commit'],
    mutationFn: async (body: GitCommitRequest): Promise<GitCommitResult> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/git/commit', { params: { path: { projectId } }, body });
      return data!;
    },
    onSuccess: (result, variables) => {
      setStatus(queryClient, projectId, result.status);
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).gitLog() });
      if (variables.rememberIdentity) void queryClient.invalidateQueries({ queryKey: queryKeys.gitIdentity() });
    },
    onError: () => refetchStatus(queryClient, projectId),
  });
}

/** PUT /api/v1/git/identity (`null` clears it). */
export function useSetGitIdentity(projectId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['git', 'identity', 'set'],
    mutationFn: async (identity: GitIdentity | null): Promise<GitIdentity | null> => {
      const { data } = await api.typed.PUT('/api/v1/git/identity', { body: { identity } });
      return data!.identity;
    },
    onSuccess: (identity) => {
      queryClient.setQueryData(queryKeys.gitIdentity(), identity);
      if (projectId) refetchStatus(queryClient, projectId);
    },
  });
}

/* ---------- events ---------- */

const REASONS_WITH_LOG: ReadonlySet<unknown> = new Set(['commit', 'init']);

/**
 * Keeps git queries fresh from the shared project event stream: `git.changed`
 * refetches status (and diffs), and the log for commit/init. A resync (missed
 * events) refetches everything.
 */
export function useGitEvents(projectId: string): void {
  const queryClient = useQueryClient();
  useProjectEvents(projectId, [EVENT_TYPES.GIT_CHANGED], (event) => {
    const keys = queryKeys.project(projectId);
    void queryClient.invalidateQueries({ queryKey: keys.gitStatus() });
    void queryClient.invalidateQueries({ queryKey: [...keys.git(), 'diff'] });
    if (REASONS_WITH_LOG.has(event.data['reason'])) void queryClient.invalidateQueries({ queryKey: keys.gitLog() });
  });
  useProjectResync(projectId, () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).git() });
  });
}
