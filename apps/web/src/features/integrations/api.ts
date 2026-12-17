import { infiniteQueryOptions, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ActivityList, Proposal, ProposalApproveRequest, ProposalList } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { fetchManifest } from '@/features/projects/api';
import { EVENT_TYPES, useProjectEvents, useProjectResync } from '@/features/editor-shell/lib/events';
import { ALL_PROPOSALS, PROPOSAL_STATUS } from './lib/proposals';

/** Rows per page of the panel lists (server maximum is 200). */
export const PAGE_SIZE = 50;
/** The rail badge only needs to know whether anything is pending; one maximal page. */
const BADGE_LIMIT = 200;

/* ---------- proposals (FR-18, human side) ---------- */

/** `GET P/proposals` (first page, for the rail badge). `status` is a lifecycle status or {@link ALL_PROPOSALS}. */
export function proposalsQueryOptions(projectId: string, status: string = ALL_PROPOSALS) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).proposalList(status),
    queryFn: async ({ signal }): Promise<ProposalList> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/proposals', {
        params: { path: { projectId }, query: { ...(status === ALL_PROPOSALS ? {} : { status: [status] }), limit: BADGE_LIMIT } },
        signal,
      });
      return data!;
    },
  });
}

/** `GET P/proposals` with cursor pagination (`cursor`, `limit` → `nextCursor`); newest first. */
export function proposalsInfiniteQueryOptions(projectId: string, status: string = ALL_PROPOSALS) {
  return infiniteQueryOptions({
    // Distinct from the plain list key (different data shape) but under the same prefix, so invalidation covers both.
    queryKey: [...queryKeys.project(projectId).proposalList(status), 'pages'] as const,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<ProposalList> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/proposals', {
        params: {
          path: { projectId },
          query: { ...(status === ALL_PROPOSALS ? {} : { status: [status] }), limit: PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) },
        },
        signal,
      });
      return data!;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data) => data.pages.flatMap((page) => page.items),
  });
}

export const useProposals = (projectId: string, status: string = ALL_PROPOSALS) => useInfiniteQuery(proposalsInfiniteQueryOptions(projectId, status));

/** Number of proposals waiting for a decision (activity rail badge). */
export function usePendingProposalCount(projectId: string): number {
  const query = useQuery({ ...proposalsQueryOptions(projectId, PROPOSAL_STATUS.PENDING), select: (list) => list.items.length });
  return query.data ?? 0;
}

/**
 * Workspace-level wiring: live refresh from `proposal.changed` plus the pending
 * count for the activity rail badge. Mounted once, independent of the panel.
 */
export function useProposalsBadge(projectId: string): number {
  useProposalEvents(projectId);
  return usePendingProposalCount(projectId);
}

/** `GET P/proposals/{id}`: canonical `unifiedDiff` + `digest` + `baseHash`. */
export function proposalQueryOptions(projectId: string, proposalId: string) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).proposal(proposalId),
    queryFn: async ({ signal }): Promise<Proposal> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/proposals/{proposalId}', {
        params: { path: { projectId, proposalId } },
        signal,
      });
      return data!;
    },
  });
}

export const useProposal = (projectId: string, proposalId: string | null) =>
  useQuery({ ...proposalQueryOptions(projectId, proposalId ?? ''), enabled: proposalId !== null });

/** Current disk hash of a file (cheap manifest request, no text). Null while unknown or unavailable. */
export function useDiskHash(projectId: string, path: string, enabled: boolean): string | null {
  const query = useQuery({
    queryKey: [...queryKeys.project(projectId).proposals(), 'disk-hash', path],
    queryFn: async () => (await fetchManifest(projectId, path)).hash,
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  return query.data ?? null;
}

function useRefreshProposals(projectId: string) {
  const queryClient = useQueryClient();
  return (proposal?: Proposal) => {
    if (proposal) queryClient.setQueryData(queryKeys.project(projectId).proposal(proposal.id), proposal);
    void queryClient.invalidateQueries({ queryKey: [...queryKeys.project(projectId).proposals(), 'list'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).activity() });
  };
}

/**
 * `POST P/proposals/{id}/approve {digest, baseHash}`: both values come from the
 * proposal the reviewer is looking at, never recomputed. 409
 * PROPOSAL_DIGEST_MISMATCH means the proposal changed under the reviewer.
 */
export function useApproveProposal(projectId: string) {
  const refresh = useRefreshProposals(projectId);
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['projects', projectId, 'proposals', 'approve'],
    mutationFn: async (input: { proposalId: string } & ProposalApproveRequest): Promise<Proposal> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/proposals/{proposalId}/approve', {
        params: { path: { projectId, proposalId: input.proposalId } },
        body: { digest: input.digest, baseHash: input.baseHash },
      });
      return data!;
    },
    onSuccess: (proposal) => refresh(proposal),
    onError: (_error, input) => {
      // Re-read what the server has now so the reviewer sees the current diff.
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).proposal(input.proposalId) });
      refresh();
    },
  });
}

/** `POST P/proposals/{id}/reject`. */
export function useRejectProposal(projectId: string) {
  const refresh = useRefreshProposals(projectId);
  return useMutation({
    mutationKey: ['projects', projectId, 'proposals', 'reject'],
    mutationFn: async (proposalId: string): Promise<Proposal> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/proposals/{proposalId}/reject', {
        params: { path: { projectId, proposalId } },
      });
      return data!;
    },
    onSuccess: (proposal) => refresh(proposal),
    onError: () => refresh(),
  });
}

/**
 * Keeps proposal queries fresh from the project event stream (`proposal.changed`),
 * and refetches after a resync (missed events). Mounted once per workspace.
 */
export function useProposalEvents(projectId: string): void {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).proposals() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).activity() });
  };
  useProjectEvents(projectId, [EVENT_TYPES.PROPOSAL_CHANGED], refresh);
  useProjectResync(projectId, refresh);
}

/* ---------- audit activity ---------- */

/** `GET P/activity` (newest first, human only) with cursor pagination. */
export function activityInfiniteQueryOptions(projectId: string, enabled = true) {
  return infiniteQueryOptions({
    queryKey: [...queryKeys.project(projectId).activity(), 'pages'] as const,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<ActivityList> => {
      const { data } = await api.typed.GET('/api/v1/projects/{projectId}/activity', {
        params: { path: { projectId }, query: { limit: PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) } },
        signal,
      });
      return data!;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data) => data.pages.flatMap((page) => page.items),
    enabled,
  });
}

export const useActivity = (projectId: string, enabled = true) => useInfiniteQuery(activityInfiniteQueryOptions(projectId, enabled));
