import { createApiClient, type ApiClient, type ApiError } from '@latexws/api-client';

type UnauthorizedListener = (error: ApiError) => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/** Register a 401 listener (the router installs one that redirects to /login). */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

/**
 * Application-wide API client. Same-origin: in development Vite proxies
 * `/api` (HTTP + WS) to 127.0.0.1:8000; in Compose the web proxy does.
 * The CSRF token lives only inside this client's in-memory store.
 */
export const api: ApiClient = createApiClient({
  onUnauthorized: (error) => {
    for (const listener of unauthorizedListeners) listener(error);
  },
});

export const API_PREFIX = '/api/v1';

export const projectPath = (projectId: string, suffix = '') =>
  `${API_PREFIX}/projects/${encodeURIComponent(projectId)}${suffix}`;
