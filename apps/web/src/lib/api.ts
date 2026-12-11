import { createApiClient, type ApiClient } from '@latexws/api-client';

/**
 * Application-wide API client. Same-origin: in development Vite proxies
 * `/api` (HTTP + WS) to 127.0.0.1:8000; in Compose the web proxy does.
 * There is no authentication: the API only accepts local same-origin access.
 */
export const api: ApiClient = createApiClient();

export const API_PREFIX = '/api/v1';

export const projectPath = (projectId: string, suffix = '') =>
  `${API_PREFIX}/projects/${encodeURIComponent(projectId)}${suffix}`;
