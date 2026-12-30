import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ProjectResearchTotals, ResearchFinding, ResearchSession } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/** What was searched (ADR-0013) and what was learnt (ADR-0018) for a project. Agents write; people decide. */

export const findingsQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: queryKeys.project(projectId).findings(),
    queryFn: async ({ signal }): Promise<ResearchFinding[]> => (await api.typed.GET('/api/v1/projects/{projectId}/research/findings', { params: { path: { projectId } }, signal })).data!.items,
  });
export const useFindings = (projectId: string) => useQuery(findingsQueryOptions(projectId));

export const useResearchSessions = (projectId: string) =>
  useQuery({
    queryKey: queryKeys.project(projectId).researchSessions(),
    queryFn: async ({ signal }): Promise<ResearchSession[]> => (await api.typed.GET('/api/v1/projects/{projectId}/research/sessions', { params: { path: { projectId } }, signal })).data!.items,
  });

/** The projects that have research and how much waits for a person: what the sidebar needs, without reading it. */
export const useResearchSummary = () =>
  useQuery({
    queryKey: queryKeys.researchSummary(),
    queryFn: async ({ signal }): Promise<ProjectResearchTotals[]> => (await api.typed.GET('/api/v1/research/summary', { signal })).data!.items,
  });

type Status = ResearchFinding['status'];
export interface Decision {
  id: string;
  status: Status;
}

/** Decides one finding or many. The page changes at once and goes back to what the server says. */
export function useDecideFindings(projectId: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.project(projectId).findings();
  return useMutation({
    mutationFn: async (decisions: readonly Decision[]) => {
      // One at a time: SQLite has one writer, and a gap can depend on the evidence before it.
      for (const { id, status } of decisions) {
        await api.typed.PUT('/api/v1/projects/{projectId}/research/findings/{findingId}/decision', { params: { path: { projectId, findingId: id } }, body: { status } });
      }
    },
    scope: { id: `research-${projectId}` },
    onMutate: async (decisions) => {
      await queryClient.cancelQueries({ queryKey: key });
      const next = new Map(decisions.map((d) => [d.id, d.status]));
      queryClient.setQueryData<ResearchFinding[]>(key, (all) => all?.map((f) => (next.has(f.id) ? { ...f, status: next.get(f.id)! } : f)));
    },
    onSettled: () => {
      // While more decisions wait, the server's answer would undo what is on screen.
      if (queryClient.isMutating({ mutationKey: ['decide', projectId] }) > 1) return;
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: queryKeys.researchSummary() });
    },
    mutationKey: ['decide', projectId],
  });
}
