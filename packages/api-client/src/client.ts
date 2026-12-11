import createClient, { type Client, type Middleware } from 'openapi-fetch';
import { CSRF_HEADER, createCsrfStore, isMutation, type CsrfStore } from './csrf';
import { ApiError, networkError, responseToApiError } from './errors';
import type { paths } from './schema';

export interface ApiClientOptions {
  /** Origin-relative by default: the SPA and API share one origin (Vite proxy / web proxy). */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  csrf?: CsrfStore;
  /** Called for every 401 so the app can route to /login. */
  onUnauthorized?: (error: ApiError) => void;
}

export interface RequestOptions {
  method?: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ApiClient {
  /** Typed client generated from openapi.json. Non-2xx responses throw ApiError. */
  typed: Client<paths>;
  /**
   * Untyped JSON request with the same CSRF/credential/error semantics. Used for
   * routes not yet present in the generated schema; replace call sites with
   * `typed` once apps/api exports the real openapi.json.
   */
  request<T>(path: string, options?: RequestOptions): Promise<T>;
  /** Raw fetch (for binary endpoints such as PDF artifacts); throws ApiError on failure. */
  fetchRaw(path: string, init?: RequestInit): Promise<Response>;
  csrf: CsrfStore;
}

function buildUrl(baseUrl: string, path: string, query?: RequestOptions['query']): string {
  const url = `${baseUrl}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  // openapi-fetch needs an absolute URL to build Request objects; in the browser
  // that is the SPA's own origin (single-origin deployment, TRD §8).
  const baseUrl = options.baseUrl ?? globalThis.location?.origin ?? '';
  const csrf = options.csrf ?? createCsrfStore();
  const baseFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  const fail = (error: ApiError): never => {
    if (error.status === 401) options.onUnauthorized?.(error);
    throw error;
  };

  /** Shared transport: same-origin cookies, CSRF on mutations, problem+json errors. */
  const send = async (input: Request): Promise<Response> => {
    const headers = new Headers(input.headers);
    const token = csrf.get();
    if (token && isMutation(input.method) && !headers.has(CSRF_HEADER)) headers.set(CSRF_HEADER, token);
    let response: Response;
    try {
      response = await baseFetch(new Request(input, { headers, credentials: 'same-origin' }));
    } catch (cause) {
      return fail(networkError(cause));
    }
    if (!response.ok) return fail(await responseToApiError(response));
    return response;
  };

  const typed = createClient<paths>({
    baseUrl,
    credentials: 'same-origin',
    fetch: (request: Request) => send(request),
  });

  const errorPassthrough: Middleware = {
    onError({ error }) {
      // openapi-fetch wraps thrown errors; keep ApiError instances intact.
      if (error instanceof ApiError) return error;
      return networkError(error);
    },
  };
  typed.use(errorPassthrough);

  const fetchRaw = (path: string, init: RequestInit = {}): Promise<Response> =>
    send(new Request(new URL(`${baseUrl}${path}`, globalThis.location?.origin ?? 'http://localhost'), init));

  const request = async <T>(path: string, opts: RequestOptions = {}): Promise<T> => {
    const headers: Record<string, string> = { Accept: 'application/json, application/problem+json', ...opts.headers };
    const init: RequestInit = { method: opts.method ?? 'GET', headers };
    if (opts.signal) init.signal = opts.signal;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const response = await fetchRaw(buildUrl('', path, opts.query), init);
    if (response.status === 204 || response.status === 205) return undefined as T;
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError({
        code: 'INVALID_RESPONSE',
        status: response.status,
        detail: 'Response body is not valid JSON',
        requestId: response.headers.get('x-request-id'),
        retryable: false,
      });
    }
  };

  return { typed, request, fetchRaw, csrf };
}
