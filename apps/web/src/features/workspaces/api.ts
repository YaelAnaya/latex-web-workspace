import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Workspace } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

export function workspacesQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.workspaces.all(),
    queryFn: async ({ signal }) => {
      const { data } = await api.typed.GET('/api/v1/workspaces', { signal });
      return data!.items;
    },
  });
}

export const useWorkspaces = () => useQuery(workspacesQueryOptions());

export function workspaceQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: queryKeys.workspaces.detail(workspaceId),
    queryFn: async ({ signal }) => {
      const { data } = await api.typed.GET('/api/v1/workspaces/{workspaceId}', { params: { path: { workspaceId } }, signal });
      return data!;
    },
  });
}

export const useWorkspace = (workspaceId: string) => useQuery(workspaceQueryOptions(workspaceId));

/** Workspace changes touch workspace counts and the projects' `workspaceIds`. */
function useInvalidateMembership() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
  };
}

export function useCreateWorkspace() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async (name: string): Promise<Workspace> => {
      const { data } = await api.typed.POST('/api/v1/workspaces', { body: { name } });
      return data!;
    },
    onSuccess: invalidate,
  });
}

export function useRenameWorkspace() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async ({ workspaceId, name }: { workspaceId: string; name: string }): Promise<Workspace> => {
      const { data } = await api.typed.PATCH('/api/v1/workspaces/{workspaceId}', { params: { path: { workspaceId } }, body: { name } });
      return data!;
    },
    onSuccess: invalidate,
  });
}

export function useDeleteWorkspace() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async (workspaceId: string) => {
      await api.typed.DELETE('/api/v1/workspaces/{workspaceId}', { params: { path: { workspaceId } } });
    },
    onSuccess: invalidate,
  });
}

/** Add or remove several projects at once (bulk actions); calls are idempotent. */
export function useWorkspaceMembership() {
  const invalidate = useInvalidateMembership();
  return useMutation({
    mutationFn: async ({ workspaceId, projectIds, member }: { workspaceId: string; projectIds: string[]; member: boolean }) => {
      for (const projectId of projectIds) {
        const params = { params: { path: { workspaceId, projectId } } };
        if (member) await api.typed.PUT('/api/v1/workspaces/{workspaceId}/projects/{projectId}', params);
        else await api.typed.DELETE('/api/v1/workspaces/{workspaceId}/projects/{projectId}', params);
      }
    },
    onSettled: invalidate,
  });
}
