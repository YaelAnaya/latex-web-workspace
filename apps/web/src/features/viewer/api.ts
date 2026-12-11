import { isApiError, type ApiClient } from '@latexws/api-client';
import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';
import { api, projectPath } from '@/lib/api';
import type { LatestArtifact, SyncRequest, SyncResult } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/** URL of an artifact's PDF (cookie-authenticated, Range-capable). */
export const artifactPdfUrl = (projectId: string, artifactId: string, download = false) =>
  `${projectPath(projectId, `/artifacts/${encodeURIComponent(artifactId)}/pdf`)}${download ? '?download=1' : ''}`;

/**
 * GET P/artifacts/latest → last valid artifact + build + staleness.
 * `null` when the project has no PDF yet (404 ARTIFACT_NOT_FOUND).
 */
export function latestArtifactQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).latestArtifact(),
    queryFn: async ({ signal }): Promise<LatestArtifact | null> => {
      try {
        const { data } = await client.typed.GET('/api/v1/projects/{projectId}/artifacts/latest', {
          params: { path: { projectId } },
          signal,
        });
        return data!;
      } catch (error) {
        if (isApiError(error) && error.status === 404 && error.code === 'ARTIFACT_NOT_FOUND') return null;
        throw error;
      }
    },
  });
}

export const useLatestArtifact = (projectId: string) => useQuery(latestArtifactQueryOptions(projectId));

/** POST P/artifacts/{id}/sync (forward/inverse). Never retried: the user asked for one jump. */
export function useSyncRequest(projectId: string) {
  return useMutation({
    mutationKey: ['projects', projectId, 'sync'],
    mutationFn: async ({ artifactId, request }: { artifactId: string; request: SyncRequest }): Promise<SyncResult> => {
      const { data } = await api.typed.POST('/api/v1/projects/{projectId}/artifacts/{artifactId}/sync', {
        params: { path: { projectId, artifactId } },
        body: request,
      });
      return data!;
    },
  });
}

/** Current disk hash of a file (`GET P/files/manifest?path=`), for the inverse-sync revision guard. */
export async function fetchDiskHash(projectId: string, path: string, client: ApiClient = api): Promise<string> {
  const { data } = await client.typed.GET('/api/v1/projects/{projectId}/files/manifest', {
    params: { path: { projectId }, query: { path } },
  });
  return data!.hash;
}
