import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api } from '@/lib/api';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function problem(status: number, code: string) {
  return new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, detail: code }), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });
}

const principal = {
  id: 'p',
  kind: 'browser',
  label: 'browser',
  projectId: null,
  scopes: ['admin'],
  createdAt: '2026-12-10T00:00:00Z',
  expiresAt: '2026-12-17T00:00:00Z',
};

afterEach(() => vi.unstubAllGlobals());

describe('settings: sign out', () => {
  it('revokes the session and returns to the login form', async () => {
    let signedIn = true;
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const { pathname } = new URL(req.url);
      calls.push(`${req.method} ${pathname}`);
      if (pathname === '/api/v1/auth/session' && req.method === 'DELETE') {
        signedIn = false;
        return new Response(null, { status: 204 });
      }
      if (pathname === '/api/v1/auth/session') return signedIn ? json({ principal, csrfToken: 'csrf-1' }) : problem(401, 'AUTH_REQUIRED');
      if (pathname === '/api/v1/tokens') return json({ items: [] });
      if (pathname === '/api/v1/projects') return json({ items: [], nextCursor: null });
      return json({ status: 'ok', version: 'test', ready: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    const queryClient = createAppQueryClient();
    const router = createAppRouter({ queryClient, api }, createMemoryHistory({ initialEntries: ['/settings'] }));
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Cerrar sesión' }));

    expect(await screen.findByRole('heading', { name: 'Acceso local' })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(calls).toContain('DELETE /api/v1/auth/session');
    expect(api.csrf.get()).toBeNull();
  });
});
