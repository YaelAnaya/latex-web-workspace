import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Space } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

export function spacesQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.spaces.all(),
    queryFn: async ({ signal }) => {
      const { data } = await api.typed.GET('/api/v1/spaces', { signal });
      return data!.items;
    },
  });
}

export const useSpaces = () => useQuery(spacesQueryOptions());

export function spaceQueryOptions(spaceId: string) {
  return queryOptions({
    queryKey: queryKeys.spaces.detail(spaceId),
    queryFn: async ({ signal }) => {
      const { data } = await api.typed.GET('/api/v1/spaces/{spaceId}', { params: { path: { spaceId } }, signal });
      return data!;
    },
  });
}

export const useSpace = (spaceId: string) => useQuery(spaceQueryOptions(spaceId));

/** Space changes touch space counts and the projects' `spaceId`. */
function useInvalidateMembership() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.spaces.all() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
  };
}

export function useCreateSpace() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async (name: string): Promise<Space> => {
      const { data } = await api.typed.POST('/api/v1/spaces', { body: { name } });
      return data!;
    },
    onSuccess: invalidate,
  });
}

export function useRenameSpace() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async ({ spaceId, name }: { spaceId: string; name: string }): Promise<Space> => {
      const { data } = await api.typed.PATCH('/api/v1/spaces/{spaceId}', { params: { path: { spaceId } }, body: { name } });
      return data!;
    },
    onSuccess: invalidate,
  });
}

export function useDeleteSpace() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async (spaceId: string) => {
      await api.typed.DELETE('/api/v1/spaces/{spaceId}', { params: { path: { spaceId } } });
    },
    onSuccess: invalidate,
  });
}

/**
 * Move projects into a space, or out of any (`spaceId: null`). A project lives in at most one
 * space (ADR-0007), so moving replaces its previous one. One request, all-or-nothing.
 */
export function useMoveProjects() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async ({ projectIds, spaceId }: { projectIds: string[]; spaceId: string | null }) => {
      const { data } = await api.typed.POST('/api/v1/projects/batch/space', { body: { projectIds, spaceId } });
      return data!;
    },
    onSettled: invalidate,
  });
}
