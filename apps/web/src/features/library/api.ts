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
  ReferenceProposal,
  ReferenceProposalDecision,
  ResearchSessionDetail,
} from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { resolveLink, resolveLinks, type LinkFailure } from './lib/link-resolver';
import { referenceFileUrl } from './lib/reference-file';
import { entryInfo, keysOf, placeEntry, type LibraryLookup, type Placement } from './lib/placement';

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

export async function fetchReference(referenceId: string, signal?: AbortSignal): Promise<ReferenceDetail> {
  const { data } = await api.typed.GET('/api/v1/library/references/{referenceId}', { params: { path: { referenceId } }, signal });
  return data!;
}

export function referenceQueryOptions(referenceId: string) {
  return queryOptions({ queryKey: queryKeys.library.detail(referenceId), queryFn: ({ signal }) => fetchReference(referenceId, signal) });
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

export async function createReference(bibtex: string): Promise<Reference> {
  const { data } = await api.typed.POST('/api/v1/library/references', { body: { bibtex } });
  return data!;
}

export function useCreateReference() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: createReference, onSuccess: () => invalidateLibrary(queryClient, []) });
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

/** What an import of `bibtex` would do. A read, although it travels as POST. */
export async function previewImport(bibtex: string, signal?: AbortSignal): Promise<ImportPreview> {
  const { data } = await api.typed.POST('/api/v1/library/import/preview', { body: { bibtex }, signal });
  return data!;
}

export function usePreviewImport() {
  return useMutation({ mutationFn: (bibtex: string) => previewImport(bibtex) });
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

/* ---------- temporary PDFs (ADR-0014) ---------- */

export function useSaveReferenceFile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ referenceId, file }: { referenceId: string; file: File }): Promise<Reference> => {
      const form = new FormData();
      form.set('file', file, file.name);
      const response = await api.fetchRaw(referenceFileUrl(referenceId), { method: 'PUT', body: form, headers: { Accept: 'application/json, application/problem+json' } });
      return (await response.json()) as Reference;
    },
    onSettled: () => invalidateLibrary(queryClient, []),
  });
}

export function useDeleteReferenceFile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (referenceId: string): Promise<void> => {
      await api.typed.DELETE('/api/v1/library/references/{referenceId}/file', { params: { path: { referenceId } } });
    },
    onSettled: () => invalidateLibrary(queryClient, []),
  });
}

/** Deletes every temporary PDF; the references stay. */
export function useClearReferenceFiles() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<void> => {
      await api.typed.DELETE('/api/v1/library/files');
    },
    onSettled: () => invalidateLibrary(queryClient, []),
  });
}

/* ---------- proposals from agents (ADR-0011, ADR-0013) ---------- */

/** They arrive from another process and the library has no event stream, so the tray asks for them. */
const PROPOSALS_INTERVAL_MS = 30_000;

export type ProposalStatus = ReferenceProposal['status'];

export const useReferenceProposals = (status: ProposalStatus = 'pending') =>
  useQuery({
    queryKey: queryKeys.library.proposals(status),
    queryFn: async ({ signal }): Promise<ReferenceProposal[]> => {
      const { data } = await api.typed.GET('/api/v1/library/proposals', { params: { query: { status } }, signal });
      return data!.items;
    },
    refetchInterval: PROPOSALS_INTERVAL_MS,
  });

export function useResearchSession(projectId: string, sessionId: string) {
  return useQuery({
    queryKey: queryKeys.library.researchSession(sessionId),
    queryFn: async ({ signal }): Promise<ResearchSessionDetail> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/research/sessions/{sessionId}', { params: { path: { projectId, sessionId } }, signal });
      return data!;
    },
  });
}

export type ProposalDecision =
  | { decision: 'accept'; resolution?: 'create' | 'link' | 'replace'; referenceId?: string; useInProject: boolean }
  | { decision: 'reject'; reason?: string };

export function useDecideProposal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ proposalId, choice }: { proposalId: string; choice: ProposalDecision }): Promise<ReferenceProposal> => {
      const params = { path: { proposalId } };
      const { data } =
        choice.decision === 'accept'
          ? await api.typed.POST('/api/v1/library/proposals/{proposalId}/accept', {
              params,
              body: { resolution: choice.resolution ?? 'create', referenceId: choice.referenceId, useInProject: choice.useInProject },
            })
          : await api.typed.POST('/api/v1/library/proposals/{proposalId}/reject', { params, body: { reason: choice.reason } });
      return data!;
    },
    // Also after a failure: the proposal may have been decided in another tab. Accepting can use
    // the reference in a project or update one that several projects use.
    onSettled: (_data, _error, { choice }) => invalidateLibrary(queryClient, choice.decision === 'accept' ? 'all' : []),
  });
}

/** Decides several; those that need their own review come back with a `code` and stay pending. */
export function useDecideProposals() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { decision: 'accept' | 'reject'; proposalIds: string[]; useInProject: boolean; reason?: string }): Promise<ReferenceProposalDecision[]> => {
      const { data } = await api.typed.POST('/api/v1/library/proposals/decisions', { body });
      return data!.items;
    },
    onSettled: () => invalidateLibrary(queryClient, 'all'),
  });
}

export function useCorrectProposal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ proposalId, bibtex }: { proposalId: string; bibtex: string }): Promise<ReferenceProposal> => {
      const { data } = await api.typed.PUT('/api/v1/library/proposals/{proposalId}', { params: { path: { proposalId } }, body: { bibtex } });
      return data!;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.library.proposals('pending') }),
  });
}

/* ---------- references from a link (ADR-0009) ---------- */

const serverLibrary: LibraryLookup = {
  classify: async (bibtex, signal) => (await previewImport(bibtex, signal)).items[0],
  reference: fetchReference,
};

export interface LinkLookup {
  placements: Placement[];
  failures: LinkFailure[];
}

/**
 * Looks up every link of `text` and places each citation against the library: the article is
 * already registered, or it is new under a free key. `payload` is the BibTeX the citations will
 * join (the import box), whose keys are avoided too. If the library cannot be asked, the citation
 * is kept as it came and the import preview decides.
 */
export async function lookupLinks(text: string, { signal, payload = '' }: { signal?: AbortSignal; payload?: string } = {}): Promise<LinkLookup> {
  const { entries, failures } = await resolveLinks(text, { signal });
  const taken = keysOf(payload);
  const placements: Placement[] = [];
  for (const bibtex of entries) {
    try {
      placements.push(await placeEntry(bibtex, serverLibrary, taken, signal));
    } catch (error) {
      if (signal?.aborted) throw error;
      placements.push({ kind: 'new', bibtex, citekey: entryInfo(bibtex)?.citekey ?? '' });
    }
  }
  return { placements, failures };
}

/**
 * One link, for the editor: the registry lookup is cached on its own (it leaves the machine), and
 * the placement is a library query, so it is asked again after every library write.
 */
export function useLinkLookup(link: string | null) {
  const citation = useQuery({
    queryKey: queryKeys.linkCitation(link ?? ''),
    queryFn: ({ signal }) => resolveLink(link!, { signal }),
    enabled: link !== null,
    retry: false,
    staleTime: Infinity,
  });
  const bibtex = link !== null ? citation.data : undefined;
  const placement = useQuery({
    queryKey: queryKeys.library.placement(bibtex ?? ''),
    queryFn: ({ signal }) => placeEntry(bibtex!, serverLibrary, new Map(), signal),
    enabled: bibtex !== undefined,
  });
  return { citation, placement };
}
