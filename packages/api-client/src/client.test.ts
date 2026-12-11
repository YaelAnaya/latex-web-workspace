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
  it('sends X-Latexws-Client on every request and JSON content type on every mutation', async () => {
    const seen: Request[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seen.push(req);
      return jsonResponse({ ok: true });
    });
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });

    await api.request('/api/v1/projects');
    await api.request('/api/v1/projects', { method: 'POST', body: { name: 'x' } });
    await api.request('/api/v1/projects/p1/lease', { method: 'DELETE' });
    await api.typed.POST('/api/v1/projects/{projectId}/lease', {
      params: { path: { projectId: 'p1' } },
      body: { takeover: false, dirtyPaths: [] },
    });

    for (const req of seen) {
      expect(req.headers.get('X-Latexws-Client')).toBe('web');
      expect(req.headers.get('Authorization')).toBeNull();
      expect(req.headers.get('X-CSRF-Token')).toBeNull();
      expect(req.credentials).toBe('same-origin');
    }
    expect(seen[0]?.headers.get('Content-Type')).toBeNull();
    expect(seen[1]?.headers.get('Content-Type')).toBe('application/json');
    expect(await seen[1]?.json()).toEqual({ name: 'x' });
    // Body-less mutation still declares JSON.
    expect(seen[2]?.method).toBe('DELETE');
    expect(seen[2]?.headers.get('Content-Type')).toBe('application/json');
    expect(seen[3]?.headers.get('Content-Type')).toBe('application/json');
  });

  it('keeps the browser multipart boundary for FormData uploads', async () => {
    const seen: Request[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seen.push(req);
      return jsonResponse({ ok: true }, { status: 201 });
    });
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });
    const form = new FormData();
    form.append('file', new Blob(['hello']), 'a.txt');

    await api.fetchRaw('/api/v1/projects/p1/files', { method: 'POST', body: form });

    const contentType = seen[0]?.headers.get('Content-Type') ?? '';
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(contentType).not.toContain('json');
    expect(seen[0]?.headers.get('X-Latexws-Client')).toBe('web');
  });

  it('typed client returns data for 2xx', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ status: 'ok', version: '0.2.0' }));
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });
    const { data } = await api.typed.GET('/api/v1/health');
    expect(data?.version).toBe('0.2.0');
  });

  it('throws ApiError parsed from problem+json', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { type: 'about:blank', title: 'Forbidden', status: 403, code: 'CROSS_ORIGIN_FORBIDDEN', detail: 'Nope', requestId: 'r1' },
        { status: 403, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });

    const err = await api.typed.GET('/api/v1/health').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'CROSS_ORIGIN_FORBIDDEN', status: 403, requestId: 'r1', retryable: false });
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
