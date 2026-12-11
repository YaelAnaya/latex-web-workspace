import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api } from '@/lib/api';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => vi.unstubAllGlobals());

function renderAt(path: string) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const { pathname } = new URL(req.url);
      calls.push(`${req.method} ${pathname}`);
      if (pathname === '/api/v1/projects') return json({ items: [], nextCursor: null });
      return json({ status: 'ok', version: 'test', ready: true });
    }),
  );
  const queryClient = createAppQueryClient();
  const router = createAppRouter({ queryClient, api }, createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, calls };
}

describe('settings page (no authentication)', () => {
  it('renders straight away without any session or token request, and has no sign-out', async () => {
    const { calls } = renderAt('/settings');
    expect(await screen.findByRole('heading', { name: 'Ajustes' })).toBeInTheDocument();
    expect(screen.getByText('Agentes (MCP)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cerrar sesión' })).not.toBeInTheDocument();
    expect(await screen.findByText('Sin proyectos')).toBeInTheDocument();
    expect(calls.some((c) => c.includes('/auth/') || c.includes('/tokens'))).toBe(false);
  });
});

describe('routing', () => {
  it('boots from / straight into /projects, with no login page', async () => {
    const { router, calls } = renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Proyectos' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects');
    expect(calls.some((c) => c.includes('/auth/'))).toBe(false);
  });

  it('has no /login route', async () => {
    const { router } = renderAt('/login');
    expect(await screen.findByText('Página no encontrada')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });
});
