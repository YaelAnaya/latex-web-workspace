import { CSRF_HEADER, type ApiClient } from '@latexws/api-client';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { api, projectPath } from '@/lib/api';
import type { Draft, DraftWriteRequest, Lease, LeaseStatus, WorkspaceSessionState, WorkspaceSessionUpdate } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

export type { Draft } from '@/lib/api-contract';

/* ---------- drafts (TRD §3) ---------- */

/** Every recoverable draft of the project, with the current `diskHash` (no text). */
export function draftsQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).drafts(),
    queryFn: async ({ signal }) => {
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}/drafts', { params: { path: { projectId } }, signal });
      return data!.items;
    },
    staleTime: 0,
  });
}

export const useDrafts = (projectId: string) => useQuery(draftsQueryOptions(projectId));

export async function listDrafts(projectId: string, client: ApiClient = api): Promise<Draft[]> {
  const { data } = await client.typed.GET('/api/v1/projects/{projectId}/drafts', { params: { path: { projectId } } });
  return data!.items;
}

/** One draft including its text (`GET P/drafts?path=`), or null. */
export async function fetchDraft(projectId: string, path: string, client: ApiClient = api): Promise<Draft | null> {
  const { data } = await client.typed.GET('/api/v1/projects/{projectId}/drafts', { params: { path: { projectId }, query: { path } } });
  return data!.items[0] ?? null;
}

export async function putDraft(projectId: string, body: DraftWriteRequest, client: ApiClient = api): Promise<Draft> {
  const { data } = await client.typed.PUT('/api/v1/projects/{projectId}/drafts', { params: { path: { projectId } }, body });
  return data!;
}

export async function deleteDraft(
  projectId: string,
  draft: { path: string; generation: string; bufferVersion: number },
  client: ApiClient = api,
): Promise<void> {
  await client.typed.DELETE('/api/v1/projects/{projectId}/drafts', {
    params: { path: { projectId }, query: { path: draft.path, generation: draft.generation, bufferVersion: draft.bufferVersion } },
  });
}

/* ---------- editor lease ---------- */

export interface LeaseApi {
  status(): Promise<LeaseStatus>;
  acquire(input: { takeover: boolean; dirtyPaths: string[] }): Promise<Lease>;
  renew(input: { generation: string; dirtyPaths: string[] }): Promise<Lease>;
  release(generation: string): Promise<void>;
  /** Fire-and-forget release that survives page unload (fetch keepalive). */
  releaseOnUnload(generation: string): void;
}

export function createLeaseApi(projectId: string, client: ApiClient = api): LeaseApi {
  return {
    async status() {
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}/lease', { params: { path: { projectId } } });
      return data!;
    },
    async acquire({ takeover, dirtyPaths }) {
      const { data } = await client.typed.POST('/api/v1/projects/{projectId}/lease', {
        params: { path: { projectId } },
        body: { takeover, dirtyPaths },
      });
      return data!;
    },
    async renew({ generation, dirtyPaths }) {
      const { data } = await client.typed.PUT('/api/v1/projects/{projectId}/lease', {
        params: { path: { projectId } },
        body: { generation, dirtyPaths },
      });
      return data!;
    },
    async release(generation) {
      await client.typed.DELETE('/api/v1/projects/{projectId}/lease', { params: { path: { projectId }, query: { generation } } });
    },
    releaseOnUnload(generation) {
      // sendBeacon cannot carry the CSRF header or use DELETE; keepalive fetch can.
      const token = client.csrf.get();
      const headers: Record<string, string> = {};
      if (token) headers[CSRF_HEADER] = token;
      try {
        void fetch(`${projectPath(projectId, '/lease')}?${new URLSearchParams({ generation }).toString()}`, {
          method: 'DELETE',
          keepalive: true,
          credentials: 'same-origin',
          headers,
        }).catch(() => undefined);
      } catch {
        /* best effort: the lease expires after its TTL anyway */
      }
    },
  };
}

/* ---------- workspace session (tabs, cursors, layout) ---------- */

export function sessionQueryOptions(projectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).session(),
    queryFn: async ({ signal }): Promise<WorkspaceSessionState> => {
      const { data } = await client.typed.GET('/api/v1/projects/{projectId}/session', { params: { path: { projectId } }, signal });
      return data!;
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
}

export async function putSession(projectId: string, body: WorkspaceSessionUpdate, client: ApiClient = api): Promise<WorkspaceSessionState> {
  const { data } = await client.typed.PUT('/api/v1/projects/{projectId}/session', { params: { path: { projectId } }, body });
  return data!;
}
