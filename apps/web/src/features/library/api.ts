import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, API_PREFIX } from '@/lib/api';
import type {
  AdoptEditsResult,
  ImportPreview,
  ImportResolution,
  ImportResult,
  LibraryFileStatus,
  Reference,
  ReferenceDetail,
  ReferenceList,
} from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/** Largest page the API serves. */
const PAGE_SIZE = 200;
/** Safety cap: 50 pages x 200 references. */
const MAX_PAGES = 50;
/** Results of the "add from the library" search and of the editor completion. */
export const SEARCH_LIMIT = 30;

/** Every page of `GET /library/references` (or of one project's references). The table filters, sorts and pages client-side. */
export async function fetchAllReferences(options: { projectId?: string; signal?: AbortSignal } = {}): Promise<Reference[]> {
  const items: Reference[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) };
    const body: ReferenceList = options.projectId
      ? (await api.typed.GET('/api/v1/projects/{projectId}/references', { params: { path: { projectId: options.projectId }, query }, signal: options.signal })).data!
      : (await api.typed.GET('/api/v1/library/references', { params: { query }, signal: options.signal })).data!;
    items.push(...body.items);
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }
  return items;
}

/** One page of the library matching `query` (server search: citekey, author, title, year, type, DOI; accents folded). */
export async function searchReferences(query: string, signal?: AbortSignal, limit = SEARCH_LIMIT): Promise<ReferenceList> {
  const { data } = await api.typed.GET('/api/v1/library/references', { params: { query: { query, limit } }, signal });
  return data!;
}

export function libraryQueryOptions() {
  return queryOptions({ queryKey: queryKeys.library.list(), queryFn: ({ signal }) => fetchAllReferences({ signal }) });
}

export const useLibrary = () => useQuery(libraryQueryOptions());

export function librarySearchQueryOptions(query: string) {
  return queryOptions({ queryKey: queryKeys.library.search(query), queryFn: ({ signal }) => searchReferences(query, signal) });
}

export const useLibrarySearch = (query: string, enabled = true) => useQuery({ ...librarySearchQueryOptions(query), enabled, placeholderData: (previous) => previous });

export function referenceQueryOptions(referenceId: string) {
  return queryOptions({
    queryKey: queryKeys.library.detail(referenceId),
    queryFn: async ({ signal }): Promise<ReferenceDetail> => {
      const { data } = await api.typed.GET('/api/v1/library/references/{referenceId}', { params: { path: { referenceId } }, signal });
      return data!;
    },
  });
}

export const useReference = (referenceId: string | null) => useQuery({ ...referenceQueryOptions(referenceId ?? ''), enabled: !!referenceId });

export function projectReferencesQueryOptions(projectId: string) {
  return queryOptions({ queryKey: queryKeys.project(projectId).references(), queryFn: ({ signal }) => fetchAllReferences({ projectId, signal }) });
}

export const useProjectReferences = (projectId: string) => useQuery(projectReferencesQueryOptions(projectId));

export function libraryFileQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).libraryFile(),
    queryFn: async ({ signal }): Promise<LibraryFileStatus> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/library-file', { params: { path: { projectId } }, signal });
      return data!;
    },
  });
}

export const useLibraryFile = (projectId: string) => useQuery(libraryFileQueryOptions(projectId));

/* ---------- invalidation ---------- */

const PROJECT_LIBRARY_KEYS: ReadonlySet<unknown> = new Set(['references', 'library-file', 'bibliography']);

/**
 * A library write can change the library list, the references a project uses, its generated
 * `pliego.bib` (state and entries in the bibliography index). `projects: 'all'` when any project
 * using a reference may be affected (replace, delete, import with replacements).
 */
export function invalidateLibrary(queryClient: QueryClient, projects: readonly string[] | 'all'): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.library.all() });
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'projects' && typeof queryKey[1] === 'string' && PROJECT_LIBRARY_KEYS.has(queryKey[2]) && (projects === 'all' || projects.includes(queryKey[1])),
  });
}

/* ---------- mutations (human-only on the server; the client declares itself `web`) ---------- */

export function useCreateReference() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (bibtex: string): Promise<Reference> => {
      const { data } = await api.typed.POST('/api/v1/library/references', { body: { bibtex } });
      return data!;
    },
    onSuccess: () => invalidateLibrary(queryClient, []),
  });
}

export function useReplaceReference() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ referenceId, bibtex }: { referenceId: string; bibtex: string }): Promise<Reference> => {
      const { data } = await api.typed.PUT('/api/v1/library/references/{referenceId}', { params: { path: { referenceId } }, body: { bibtex } });
      return data!;
    },
    onSuccess: () => invalidateLibrary(queryClient, 'all'),
  });
}

/** Deletes one or several references (one request each; there is no batch delete). Resolves the ids that failed. */
export function useDeleteReferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (referenceIds: readonly string[]): Promise<string[]> => {
      const results = await Promise.allSettled(
        referenceIds.map((referenceId) => api.typed.DELETE('/api/v1/library/references/{referenceId}', { params: { path: { referenceId } } })),
      );
      return referenceIds.filter((_, i) => results[i]!.status === 'rejected');
    },
    onSettled: (_data, _error, referenceIds) => {
      for (const id of referenceIds) queryClient.removeQueries({ queryKey: queryKeys.library.detail(id) });
      invalidateLibrary(queryClient, 'all');
    },
  });
}

export function usePreviewImport() {
  return useMutation({
    mutationFn: async (bibtex: string): Promise<ImportPreview> => {
      const { data } = await api.typed.POST('/api/v1/library/import/preview', { body: { bibtex } });
      return data!;
    },
  });
}

export function useImportLibrary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ bibtex, resolutions }: { bibtex: string; resolutions: Record<string, ImportResolution> }): Promise<ImportResult> => {
      const { data } = await api.typed.POST('/api/v1/library/import', { body: { bibtex, resolutions } });
      return data!;
    },
    onSuccess: (result) => invalidateLibrary(queryClient, result.replaced > 0 ? 'all' : []),
  });
}

/** Use (or stop using) several references in one project; one request, all or nothing. */
export function useSetUsage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ referenceIds, projectId, used }: { referenceIds: string[]; projectId: string; used: boolean }): Promise<Reference[]> => {
      const { data } = await api.typed.POST('/api/v1/library/references/batch/usage', { body: { referenceIds, projectId, used } });
      return data!.items;
    },
    onSettled: (_data, _error, { projectId }) => invalidateLibrary(queryClient, [projectId]),
  });
}

/** PUT/DELETE `/projects/{id}/references/{referenceId}` (idempotent). */
export async function setReferenceUsage(projectId: string, referenceId: string, used: boolean): Promise<Reference> {
  const params = { path: { projectId, referenceId } };
  const { data } = used
    ? await api.typed.PUT('/api/v1/projects/{projectId}/references/{referenceId}', { params })
    : await api.typed.DELETE('/api/v1/projects/{projectId}/references/{referenceId}', { params });
  return data!;
}

export function useReferenceUsage(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ referenceId, used }: { referenceId: string; used: boolean }) => setReferenceUsage(projectId, referenceId, used),
    onSettled: () => invalidateLibrary(queryClient, [projectId]),
  });
}

export function useRestoreLibraryFile(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<LibraryFileStatus> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/library-file/restore', { params: { path: { projectId } } });
      return data!;
    },
    onSuccess: (status) => queryClient.setQueryData(queryKeys.project(projectId).libraryFile(), status),
    onSettled: () => invalidateLibrary(queryClient, [projectId]),
  });
}

export function useAdoptLibraryFileEdits(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<AdoptEditsResult> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/library-file/adopt-edits', { params: { path: { projectId } } });
      return data!;
    },
    onSuccess: (result) => queryClient.setQueryData(queryKeys.project(projectId).libraryFile(), result.file),
    // Adopted edits replace library references other projects may use.
    onSettled: () => invalidateLibrary(queryClient, 'all'),
  });
}

/** `GET /library/export` (all, or the given ids) saved as a `.bib` download. */
export async function downloadLibraryExport(referenceIds?: readonly string[], filename = 'library.bib'): Promise<void> {
  const query = referenceIds?.length ? `?ids=${encodeURIComponent(referenceIds.join(','))}` : '';
  const response = await api.fetchRaw(`${API_PREFIX}/library/export${query}`, { headers: { Accept: 'text/x-bibtex' } });
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
