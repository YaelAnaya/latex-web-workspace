import { isApiError, type ApiClient } from '@latexws/api-client';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { SessionInfo } from './api-contract';
import { queryKeys } from './query-keys';

/**
 * GET /api/v1/auth/session — "who am I" for the HttpOnly session cookie;
 * also returns the CSRF token again after a page reload (ADR-0001 §3), so
 * the token never needs client-side persistence. 401 → not signed in.
 */
export function sessionQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.session(),
    queryFn: async ({ signal }) => {
      const { data } = await client.typed.GET('/api/v1/auth/session', { signal });
      if (data?.csrfToken) client.csrf.set(data.csrfToken);
      return data!;
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** POST /api/v1/auth/session: consumes the one-time CLI code, sets the cookie, returns the CSRF token. */
export async function login(client: ApiClient, code: string): Promise<SessionInfo> {
  const { data } = await client.typed.POST('/api/v1/auth/session', { body: { code: code.trim() } });
  client.csrf.set(data?.csrfToken ?? null);
  return data!;
}

export async function logout(client: ApiClient, queryClient: QueryClient): Promise<void> {
  try {
    await client.typed.DELETE('/api/v1/auth/session');
  } finally {
    client.csrf.set(null);
    queryClient.clear();
  }
}

export const AUTH_CHECK = { AUTHENTICATED: 'authenticated', UNAUTHENTICATED: 'unauthenticated' } as const;
export type AuthCheck = (typeof AUTH_CHECK)[keyof typeof AUTH_CHECK];

/** Resolves the auth state for route guards. Non-401 errors propagate to the route error boundary. */
export async function checkAuth(client: ApiClient, queryClient: QueryClient): Promise<AuthCheck> {
  try {
    await queryClient.ensureQueryData(sessionQueryOptions(client));
    return AUTH_CHECK.AUTHENTICATED;
  } catch (error) {
    if (isApiError(error) && (error.status === 401 || error.status === 403)) return AUTH_CHECK.UNAUTHENTICATED;
    throw error;
  }
}
