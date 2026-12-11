import { ApiError, createApiClient } from '@latexws/api-client';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from './query-client';
import { createAppRouter } from './router';

function problem(status: number, code: string) {
  return new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, detail: code }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });
}

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function setup(path: string, handler: (req: Request) => Response) {
  const fetchMock = vi.fn(async (req: Request) => handler(req));
  const api = createApiClient({ baseUrl: 'http://127.0.0.1:5173', fetch: fetchMock as unknown as typeof fetch });
  const queryClient = createAppQueryClient();
  const router = createAppRouter({ queryClient, api }, createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, fetchMock, api };
}

describe('auth guard', () => {
  it('redirects to /login (keeping the target) when the session check returns 401', async () => {
    const { router } = setup('/projects', (req) =>
      new URL(req.url).pathname === '/api/v1/auth/session' ? problem(401, 'AUTH_REQUIRED') : json({ status: 'ok', version: 't', ready: true }),
    );
    expect(await screen.findByRole('heading', { name: 'Acceso local' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toEqual({ redirect: '/projects' });
  });

  it('protects nested workspace routes too', async () => {
    const { router } = setup('/projects/abc/settings', () => problem(401, 'AUTH_REQUIRED'));
    await screen.findByRole('heading', { name: 'Acceso local' });
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toEqual({ redirect: '/projects/abc/settings' });
  });

  it('lets an authenticated session through and restores the CSRF token in memory', async () => {
    const { router, api } = setup('/projects', (req) => {
      const { pathname } = new URL(req.url);
      if (pathname === '/api/v1/auth/session') {
        return json({
          principal: { id: 'p', kind: 'browser', label: 'browser', projectId: null, scopes: ['project:read'], createdAt: '2026-12-10T00:00:00Z', expiresAt: '2026-12-17T00:00:00Z' },
          csrfToken: 'csrf-1',
        });
      }
      if (pathname === '/api/v1/projects') return json({ items: [], nextCursor: null });
      return json({ status: 'ok', version: 'test', ready: true });
    });
    expect(await screen.findByRole('heading', { name: 'Proyectos' })).toBeInTheDocument();
    expect(await screen.findByText('Aún no tienes proyectos')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects');
    expect(api.csrf.get()).toBe('csrf-1');
  });

  it('surfaces non-auth failures instead of redirecting', async () => {
    const { router } = setup('/projects', () => problem(503, 'SERVICE_UNAVAILABLE'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects');
  });

  it('sanitises the redirect target', async () => {
    const { router } = setup('/login?redirect=%2F%2Fevil.example', () => problem(401, 'AUTH_REQUIRED'));
    await screen.findByRole('heading', { name: 'Acceso local' });
    expect(router.state.location.search).toEqual({ redirect: '/projects' });
  });

  it('exposes ApiError instances to callers', () => {
    expect(new ApiError({ code: 'X', status: 401, detail: '', requestId: null, retryable: false }).isUnauthorized).toBe(true);
  });
});
