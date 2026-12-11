import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client';
import { ApiError } from './errors';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

describe('createApiClient', () => {
  it('attaches X-CSRF-Token only on mutations and sends same-origin credentials', async () => {
    const seen: Request[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seen.push(req);
      return jsonResponse({ ok: true });
    });
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });
    api.csrf.set('tok-123');

    await api.request('/api/v1/projects');
    await api.request('/api/v1/projects', { method: 'POST', body: { name: 'x' } });

    expect(seen[0]?.headers.get('X-CSRF-Token')).toBeNull();
    expect(seen[1]?.headers.get('X-CSRF-Token')).toBe('tok-123');
    expect(seen[1]?.credentials).toBe('same-origin');
    expect(await seen[1]?.json()).toEqual({ name: 'x' });
  });

  it('typed client returns data for 2xx', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ status: 'ok', version: '0.2.0' }));
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });
    const { data } = await api.typed.GET('/api/v1/health');
    expect(data?.version).toBe('0.2.0');
  });

  it('throws ApiError parsed from problem+json and notifies on 401', async () => {
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { type: 'about:blank', title: 'Unauthorized', status: 401, code: 'AUTH_REQUIRED', detail: 'Sign in', requestId: 'r1' },
        { status: 401, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch, onUnauthorized });

    const err = await api.typed.GET('/api/v1/health').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'AUTH_REQUIRED', status: 401, requestId: 'r1', retryable: false });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it('maps network failures to a retryable NETWORK_ERROR', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });
    await expect(api.request('/api/v1/health')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0, retryable: true });
    await expect(api.typed.GET('/api/v1/health')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});
