import type { ApiClient, components } from '@latexws/api-client';
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Build, BuildCreateRequest, BuildList, LogChunk } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { isActiveStatus } from './lib/build-state';
import { buildFingerprint, IdempotencyKeys, isRetryable } from './lib/idempotency';

type FileEntry = components['schemas']['FileEntry'];

/** Builds shown in the UI (newest first). The status bar and log only need the head. */
const BUILDS_PAGE = 10;
/** Fallback polling while a build is active, in case the events socket is down. */
const ACTIVE_POLL_MS = 1500;
const WORKER_DOWN_POLL_MS = 10_000;

/* ---------- builds ---------- */

export function buildsQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).builds(),
    queryFn: async ({ signal }): Promise<BuildList> => {
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}/builds', {
        params: { path: { projectId }, query: { limit: BUILDS_PAGE } },
        signal,
      });
      return data!;
    },
    refetchInterval: (query) => {
      const list = query.state.data;
      if (list?.items.some((b) => isActiveStatus(b.status))) return ACTIVE_POLL_MS;
      // Worker down: notice when it comes back even if no event arrives.
      return list && !list.worker.available ? WORKER_DOWN_POLL_MS : false;
    },
  });
}

export const useBuilds = (projectId: string) => useQuery(buildsQueryOptions(projectId));

/** Upserts a build into the cached list (from a 202 response or a `build.status` event). */
export function upsertBuild(queryClient: QueryClient, projectId: string, build: Build): void {
  queryClient.setQueryData<BuildList>(queryKeys.project(projectId).builds(), (list) => {
    if (!list) return list;
    const index = list.items.findIndex((b) => b.id === build.id);
    const items = index >= 0 ? list.items.map((b, i) => (i === index ? { ...b, ...build } : b)) : [build, ...list.items];
    return { ...list, items };
  });
}

export interface StartBuildInput extends BuildCreateRequest {
  /** Reused across retries of the same intent (see IdempotencyKeys). */
  idempotencyKey: string;
}

/** One registry per page load: keys survive re-renders and remounts of the toolbar. */
export const buildIdempotencyKeys = new IdempotencyKeys();

/** Identity of a build intent: same project + same parameters ⇒ same key until settled. */
export const buildIntent = (projectId: string, request: BuildCreateRequest) => `${projectId}|${buildFingerprint(request)}`;

/**
 * POST P/builds with `Idempotency-Key`. Retrying is safe because the key
 * is part of the variables: a network failure is retried once with the
 * same key, and a later manual click with the same parameters reuses it
 * until the server gave a definitive answer.
 */
export function useStartBuild(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'builds', 'start'],
    mutationFn: async ({ idempotencyKey, ...body }: StartBuildInput) => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/builds', {
        params: { path: { projectId }, header: { 'Idempotency-Key': idempotencyKey } },
        body,
      });
      return data!;
    },
    retry: (failureCount, error) => failureCount < 1 && isRetryable(error),
    retryDelay: 600,
    onSettled: (_build, error, input) => buildIdempotencyKeys.settle(buildIntent(projectId, input), error ?? undefined),
    onSuccess: (build) => {
      upsertBuild(queryClient, projectId, build);
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).builds() });
    },
  });
}

export function useCancelBuild(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'builds', 'cancel'],
    mutationFn: async (buildId: string) => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/builds/{buildId}/cancel', {
        params: { path: { projectId, buildId } },
      });
      return data!;
    },
    onSuccess: (build) => upsertBuild(queryClient, projectId, build),
  });
}

/* ---------- logs ---------- */

const LOG_CHUNK_BYTES = 256 * 1024;

export function fetchLogChunk(projectId: string, client: ApiClient = api) {
  return async (buildId: string, offset: number, signal: AbortSignal): Promise<LogChunk> => {
    const { data } = await client.typed.GET('/api/v1/projects/{projectId}/builds/{buildId}/logs', {
      params: { path: { projectId, buildId }, query: { offset, limit: LOG_CHUNK_BYTES } },
      signal,
    });
    return data!;
  };
}

/* ---------- diagnostics (build source; LSP ones come from the editor's store) ---------- */

export function buildDiagnosticsQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).diagnostics('build'),
    queryFn: async ({ signal }) => {
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}/diagnostics', {
        params: { path: { projectId }, query: { source: 'build' } },
        signal,
      });
      return data!;
    },
  });
}

export const useBuildDiagnostics = (projectId: string) => useQuery(buildDiagnosticsQueryOptions(projectId));

/* ---------- root .tex candidates (settings + toolbar root picker) ---------- */

const TEX_SCAN = { MAX_DEPTH: 3, MAX_DIRS: 40 } as const;

/**
 * Lists `.tex` files for the root picker with a bounded breadth-first walk of
 * `GET P/files` (directories are lazy). Hidden directories are skipped; root
 * documents almost always live near the top of the project.
 */
export async function listTexFiles(projectId: string, client: ApiClient = api, signal?: AbortSignal): Promise<string[]> {
  const found: string[] = [];
  const queue: { parent: string; depth: number }[] = [{ parent: '', depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && visited < TEX_SCAN.MAX_DIRS) {
    const { parent, depth } = queue.shift()!;
    visited += 1;
    let cursor: string | null = null;
    do {
      const query: { parent: string; limit: number; cursor?: string } = { parent, limit: 200 };
      if (cursor) query.cursor = cursor;
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}/files', {
        params: { path: { projectId }, query },
        ...(signal ? { signal } : {}),
      });
      const page = data!;
      for (const entry of page.items as FileEntry[]) {
        if (entry.kind === 'dir') {
          if (depth + 1 <= TEX_SCAN.MAX_DEPTH && !entry.name.startsWith('.')) queue.push({ parent: entry.path, depth: depth + 1 });
        } else if (entry.name.toLowerCase().endsWith('.tex')) {
          found.push(entry.path);
        }
      }
      cursor = page.nextCursor ?? null;
    } while (cursor);
  }
  return found.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
}

export function texFilesQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: [...queryKeys.project(projectId).files('*'), 'tex'] as const,
    queryFn: ({ signal }) => listTexFiles(projectId, client, signal),
    staleTime: 30_000,
  });
}

export const useTexFiles = (projectId: string, enabled = true) => useQuery({ ...texFilesQueryOptions(projectId), enabled });
