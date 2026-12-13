import type { ApiClient } from '@latexws/api-client';
import { infiniteQueryOptions, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, projectPath } from '@/lib/api';
import type { CreateProjectRequest, FileEntry, FileManifest, FileRenameRequest, Project, ProjectList, ProjectSettingsPatch, ProjectStatus } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/* ---------- wired: health, projects, directories ---------- */

export function healthQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.health(),
    queryFn: async ({ signal }) => {
      // 503 (not ready) is reported as an ApiError → "server unavailable".
      const { data } = await client.typed.GET('/api/v1/health', { signal });
      return data ?? null;
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}

export const useHealth = () => useQuery(healthQueryOptions());

export function projectsQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.projects.list(),
    queryFn: async ({ signal }) => {
      // Follow `nextCursor` so every registered project is listed, not just the first page.
      const items: ProjectList['items'] = [];
      let cursor: string | null | undefined;
      do {
        const { data } = await client.typed.GET('/api/v1/projects', { params: { query: { limit: 200, cursor } }, signal });
        items.push(...data!.items);
        cursor = data!.nextCursor;
      } while (cursor);
      return { items, nextCursor: null };
    },
    // Recents first (APP_FLOW §1).
    select: (page) => [...page.items].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt)),
  });
}

export const useProjects = () => useQuery(projectsQueryOptions());

/** Root views: one lifecycle status, optionally one workspace; most recently opened first. */
export function filteredProjectsQueryOptions(status: ProjectStatus, workspaceId: string | null = null) {
  return queryOptions({
    queryKey: queryKeys.projects.filtered(status, workspaceId),
    queryFn: async ({ signal }) => {
      const items: Project[] = [];
      let cursor: string | null | undefined;
      do {
        const query: { limit: number; status: ProjectStatus; cursor?: string; workspace?: string } = { limit: 200, status };
        if (cursor) query.cursor = cursor;
        if (workspaceId) query.workspace = workspaceId;
        const { data } = await api.typed.GET('/api/v1/projects', { params: { query }, signal });
        items.push(...data!.items);
        cursor = data!.nextCursor;
      } while (cursor);
      return items.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
    },
  });
}

export const useFilteredProjects = (status: ProjectStatus, workspaceId: string | null = null) =>
  useQuery(filteredProjectsQueryOptions(status, workspaceId));

/** Archive/trash several projects; each change is one request (audited server-side). */
export function useProjectLifecycle() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectIds, change, value }: { projectIds: string[]; change: 'archive' | 'trash'; value: boolean }) => {
      for (const projectId of projectIds) {
        const params = { params: { path: { projectId } } };
        if (change === 'archive') await api.typed.PUT('/api/v1/projects/{projectId}/archive', { ...params, body: { archived: value } });
        else await api.typed.PUT('/api/v1/projects/{projectId}/trash', { ...params, body: { trashed: value } });
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all() });
    },
  });
}

/** "Delete permanently" from the trash: unregisters only, files stay on disk. */
export function useUnregisterProjects() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (projectIds: string[]) => {
      for (const projectId of projectIds) await api.typed.DELETE('/api/v1/projects/{projectId}', { params: { path: { projectId } } });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all() });
      void queryClient.invalidateQueries({ queryKey: ['workspace', 'directories'] });
    },
  });
}

export function projectQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.projects.detail(projectId),
    queryFn: async ({ signal }) => {
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}', { params: { path: { projectId } }, signal });
      return data!;
    },
  });
}

export const useProject = (projectId: string) => useQuery(projectQueryOptions(projectId));

export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CreateProjectRequest) => {
      const { data } = await api.typed.POST('/api/v1/projects', { body });
      return data!;
    },
    onSuccess: (project) => {
      queryClient.setQueryData(queryKeys.projects.detail(project.id), project);
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.list() });
      void queryClient.invalidateQueries({ queryKey: ['workspace', 'directories'] });
    },
  });
}

/** Server directory picker, limited to the registered workspace root (APP_FLOW §2, UX §8). */
export function directoriesQueryOptions(parent: string, client: ApiClient = api) {
  return infiniteQueryOptions({
    queryKey: queryKeys.directories(parent),
    queryFn: async ({ pageParam, signal }) => {
      const query: { parent: string; limit: number; cursor?: string } = { parent, limit: 100 };
      if (pageParam) query.cursor = pageParam;
      const { data } = await client.typed.GET('/api/v1/workspace/directories', { params: { query }, signal });
      return data!;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? null,
  });
}

/* ---------- files (FR-01, M2-03) ---------- */

const FILE_PAGE_LIMIT = 200; // GET P/files accepts 1..200 (openapi.json)

/** One directory level, every page (directories first). `parent = ''` is the project root. */
export function fileListQueryOptions(projectId: string, parent: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).files(parent),
    queryFn: async ({ signal }): Promise<FileEntry[]> => {
      const items: FileEntry[] = [];
      let cursor: string | null = null;
      // Follow cursors (bounded) so a large directory is still fully listed.
      for (let page = 0; page < 20; page++) {
        const query: { parent: string; limit: number; cursor?: string } = { parent, limit: FILE_PAGE_LIMIT };
        if (cursor) query.cursor = cursor;
        const { data } = await client.typed.GET('/api/v1/projects/{projectId}/files', {
          params: { path: { projectId }, query },
          signal,
        });
        items.push(...data!.items);
        cursor = data!.nextCursor ?? null;
        if (!cursor) break;
      }
      return items;
    },
    staleTime: 30_000,
  });
}

export const useFileList = (projectId: string, parent: string, enabled = true) =>
  useQuery({ ...fileListQueryOptions(projectId, parent), enabled });

/** Precondition hash for rename/delete (file diskHash or directory manifest hash). */
export async function fetchManifest(projectId: string, path: string, client: ApiClient = api): Promise<FileManifest> {
  const { data } = await client.typed.GET('/api/v1/projects/{projectId}/files/manifest', {
    params: { path: { projectId }, query: { path } },
  });
  return data!;
}

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

function invalidateFiles(queryClient: ReturnType<typeof useQueryClient>, projectId: string, ...paths: string[]) {
  const parents = new Set(paths.map(parentOf));
  for (const parent of parents) void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).files(parent) });
}

export const CREATE_KINDS = { DIRECTORY: 'directory', ASSET: 'asset' } as const;

/**
 * Current editor lease generation. Browser tree mutations carry it: while a
 * lease is active only its holder may create, rename or delete (`409
 * LEASE_CONFLICT` otherwise), so another tab can never remove a file that has
 * unsaved changes elsewhere.
 */
export type LeaseGenerationGetter = () => string | null;

/** POST P/files (multipart): create a directory or upload an asset. Never overwrites. */
export function useCreateEntry(projectId: string, getGeneration?: LeaseGenerationGetter) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'files', 'create'],
    mutationFn: async (input: { path: string; kind: 'directory' } | { path: string; kind: 'asset'; file: Blob }) => {
      const form = new FormData();
      form.set('path', input.path);
      form.set('kind', input.kind);
      const generation = getGeneration?.();
      if (generation) form.set('generation', generation);
      if (input.kind === 'asset') form.set('file', input.file, input.path.slice(input.path.lastIndexOf('/') + 1));
      const response = await api.fetchRaw(projectPath(projectId, '/files'), {
        method: 'POST',
        body: form,
        headers: { Accept: 'application/json, application/problem+json' },
      });
      return (await response.json()) as FileEntry;
    },
    onSuccess: (entry) => invalidateFiles(queryClient, projectId, entry.path),
  });
}

/**
 * Creates an empty text file with `PUT P/document` + `If-None-Match: *`.
 * Browser document writes must carry the editor lease generation.
 */
export function useCreateTextFile(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'files', 'create-text'],
    mutationFn: async ({ path, generation }: { path: string; generation: string | null }) => {
      const body: { path: string; text: string; eol: 'LF'; bom: boolean; generation?: string; version?: number } = { path, text: '', eol: 'LF', bom: false };
      if (generation) {
        body.generation = generation;
        body.version = 0;
      }
      const { data } = await api.typed.PUT('/api/v1/projects/{projectId}/document', {
        params: { path: { projectId }, header: { 'If-None-Match': '*' } },
        body,
      });
      return data!;
    },
    onSuccess: (result) => invalidateFiles(queryClient, projectId, result.path),
  });
}

/** Rename/move with the manifest precondition (fetched right before). */
export function useRenameEntry(projectId: string, getGeneration?: LeaseGenerationGetter) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'files', 'rename'],
    mutationFn: async ({ from, to }: { from: string; to: string }) => {
      const manifest = await fetchManifest(projectId, from);
      const body: FileRenameRequest = manifest.kind === 'dir' ? { from, to, manifestHash: manifest.hash } : { from, to, baseHash: manifest.hash };
      const generation = getGeneration?.();
      if (generation) body.generation = generation;
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/files/rename', { params: { path: { projectId } }, body });
      return data!;
    },
    onSuccess: (_entry, { from, to }) => {
      invalidateFiles(queryClient, projectId, from, to);
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).files(from) });
    },
  });
}

/** Delete with `expectedHash` = the manifest hash the user confirmed. */
export function useDeleteEntry(projectId: string, getGeneration?: LeaseGenerationGetter) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'files', 'delete'],
    mutationFn: async ({ path, expectedHash }: { path: string; expectedHash: string }) => {
      const generation = getGeneration?.();
      await api.typed.DELETE('/api/v1/projects/{projectId}/files', {
        params: { path: { projectId }, query: { path, expectedHash, confirm: true, ...(generation ? { generation } : {}) } },
      });
    },
    onSuccess: (_void, { path }) => {
      invalidateFiles(queryClient, projectId, path);
      queryClient.removeQueries({ queryKey: queryKeys.project(projectId).files(path) });
    },
  });
}

/** Same-origin asset URL (same-origin only; safe content types + nosniff server-side). */
export const assetUrl = (projectId: string, path: string) =>
  `${projectPath(projectId, '/assets')}?${new URLSearchParams({ path }).toString()}`;

/** PATCH P/settings (edited from the project settings page and the root-file menu). */
export function useUpdateProjectSettings(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'settings'],
    mutationFn: async (body: ProjectSettingsPatch) => {
      const { data } = await api.typed.PATCH('/api/v1/projects/{projectId}/settings', { params: { path: { projectId } }, body });
      return data!;
    },
    onSuccess: (project) => queryClient.setQueryData(queryKeys.projects.detail(project.id), project),
  });
}

/** PUT P/trust (admin human only; toggled from the project settings page). */
export function useSetTrust(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'trust'],
    mutationFn: async (trusted: boolean) => {
      const { data } = await api.typed.PUT('/api/v1/projects/{projectId}/trust', { params: { path: { projectId } }, body: { trusted } });
      return data!;
    },
    onSuccess: (project) => queryClient.setQueryData(queryKeys.projects.detail(project.id), project),
  });
}
