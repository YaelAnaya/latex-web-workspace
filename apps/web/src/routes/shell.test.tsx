import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api } from '@/lib/api';
import { useShellStore } from '@/stores/shell-store';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const NOW = '2026-12-12T10:00:00Z';
function project(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    rootRelativePath: name,
    displayName: name,
    trusted: true,
    createdAt: NOW,
    lastOpenedAt: NOW,
    rootAvailable: true,
    settings: { rootTex: 'main.tex', engine: 'pdflatex', autoBuild: false, autoSave: false, debounceMs: 800, timeoutSeconds: 120 },
    archivedAt: null as string | null,
    trashedAt: null as string | null,
    workspaceIds: [] as string[],
    ...extra,
  };
}
const workspace = (id: string, name: string, projectCount = 0) => ({ id, name, createdAt: NOW, updatedAt: NOW, projectCount });

interface Fixture {
  projects?: ReturnType<typeof project>[];
  workspaces?: ReturnType<typeof workspace>[];
}

function renderAt(path: string, fixture: Fixture = {}) {
  const calls: string[] = [];
  const projects = fixture.projects ?? [];
  const workspaces = fixture.workspaces ?? [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const url = new URL(req.url);
      calls.push(`${req.method} ${url.pathname}${url.search}`);
      if (url.pathname === '/api/v1/projects' && req.method === 'GET') {
        const status = url.searchParams.get('status') ?? 'all';
        const ws = url.searchParams.get('workspace');
        const items = projects.filter((p) => {
          if (ws && !p.workspaceIds.includes(ws)) return false;
          if (status === 'active') return !p.archivedAt && !p.trashedAt;
          if (status === 'archived') return !!p.archivedAt && !p.trashedAt;
          if (status === 'trashed') return !!p.trashedAt;
          return true;
        });
        return json({ items, nextCursor: null });
      }
      if (url.pathname === '/api/v1/workspaces' && req.method === 'GET') return json({ items: workspaces });
      if (url.pathname === '/api/v1/workspaces' && req.method === 'POST') {
        const body = (await req.json()) as { name: string };
        return json(workspace('w-new', body.name), 201);
      }
      const one = /^\/api\/v1\/workspaces\/([^/]+)$/.exec(url.pathname);
      if (one) return json(workspaces.find((w) => w.id === one[1]) ?? workspace(one[1]!, '?'));
      if (url.pathname === '/api/v1/git/identity') return json({ identity: null });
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

beforeEach(() => useShellStore.setState({ sidebarCollapsed: false, sidebarWorkspaces: 5 }));
afterEach(() => vi.unstubAllGlobals());

describe('routing (no authentication)', () => {
  it('boots from / straight into /projects, with no login page', async () => {
    const { router, calls } = renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Proyectos', level: 1 })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects');
    expect(calls.some((c) => c.includes('/auth/'))).toBe(false);
  });

  it('has no /login route', async () => {
    const { router } = renderAt('/login');
    expect(await screen.findByText('Página no encontrada')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('/settings redirects to /config, a settings table with the agents (MCP) row', async () => {
    const { router } = renderAt('/settings');
    expect(await screen.findByRole('heading', { name: 'Configuración', level: 1 })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/config');
    const table = screen.getByRole('table', { name: 'Configuración' });
    expect(within(table).getByRole('rowheader', { name: 'Agentes (MCP)' })).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: 'Workspaces visibles en la barra lateral' })).toBeInTheDocument();
  });
});

describe('sidebar', () => {
  it('links every root view and marks the current one', async () => {
    renderAt('/archive');
    const nav = await screen.findByRole('complementary', { name: 'Barra lateral' });
    for (const name of ['Proyectos', 'Biblioteca', 'Archivo', 'Papelera', 'Configuración']) {
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument();
    }
    expect(within(nav).getByRole('link', { name: 'Archivo' })).toHaveAttribute('aria-current', 'page');
  });

  it('the logo is the collapse trigger, and ⌘B toggles too (the state persists)', async () => {
    const user = userEvent.setup();
    renderAt('/projects');
    const trigger = await screen.findByRole('button', { name: 'Contraer la barra lateral (⌘B)' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await user.click(trigger);
    expect(useShellStore.getState().sidebarCollapsed).toBe(true);
    const expand = screen.getByRole('button', { name: 'Expandir la barra lateral (⌘B)' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    // Collapsed: labels stay as accessible names.
    expect(screen.getByRole('link', { name: 'Biblioteca' })).toBeInTheDocument();
    act(() => void fireEvent.keyDown(window, { key: 'b', metaKey: true }));
    expect(useShellStore.getState().sidebarCollapsed).toBe(false);
  });

  it('lists up to N workspaces and groups the rest under "N more"', async () => {
    const user = userEvent.setup();
    const workspaces = ['Artículos', 'Borradores', 'Cursos', 'Datos', 'Estancia', 'Figuras', 'Tesis'].map((n, i) => workspace(`w${i}`, n, i));
    renderAt('/projects', { workspaces });
    const section = await screen.findByRole('region', { name: 'Workspaces' });
    await waitFor(() => expect(within(section).getAllByRole('link')).toHaveLength(5));
    await user.click(within(section).getByRole('button', { name: '2 más' }));
    const search = await screen.findByRole('textbox', { name: 'Buscar workspaces' });
    await user.type(search, 'tes');
    expect(screen.getByRole('button', { name: /Tesis/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Figuras/ })).not.toBeInTheDocument();
  });

  it('an open workspace hidden in the overflow is still listed', async () => {
    const workspaces = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n, i) => workspace(`w${i}`, n));
    renderAt('/workspaces/w6', { workspaces });
    const section = await screen.findByRole('region', { name: 'Workspaces' });
    await waitFor(() => expect(within(section).getByRole('link', { name: 'G' })).toHaveAttribute('aria-current', 'page'));
  });

  it('[+] creates a workspace inline and opens it', async () => {
    const user = userEvent.setup();
    const { router, calls } = renderAt('/projects');
    await user.click(await screen.findByRole('button', { name: 'Nuevo workspace' }));
    await user.type(screen.getByRole('textbox', { name: 'Nombre del workspace' }), 'Tesis{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/workspaces/w-new'));
    expect(calls).toContain('POST /api/v1/workspaces');
  });
});

describe('root views are tables', () => {
  it('/projects lists active projects only, with workspace tags, saved views and a paged footer', async () => {
    const { calls } = renderAt('/projects', {
      workspaces: [workspace('w1', 'Tesis', 1)],
      projects: [project('p1', 'capitulo-1', { workspaceIds: ['w1'] }), project('p2', 'viejo', { archivedAt: NOW })],
    });
    const table = await screen.findByRole('table', { name: 'Proyectos' });
    expect(await within(table).findByRole('link', { name: 'capitulo-1' })).toBeInTheDocument();
    expect(within(table).queryByText('viejo')).not.toBeInTheDocument();
    expect(within(table).getByText('Tesis')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Todos/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('0 de 1 fila seleccionada')).toBeInTheDocument();
    expect(screen.getByText('Página 1 de 1')).toBeInTheDocument();
    expect(calls.some((c) => c.startsWith('GET /api/v1/projects?') && c.includes('status=active'))).toBe(true);
  });

  it('the "No workspace" view hides projects that belong to one', async () => {
    const user = userEvent.setup();
    renderAt('/projects', {
      workspaces: [workspace('w1', 'Tesis', 1)],
      projects: [project('p1', 'en-tesis', { workspaceIds: ['w1'] }), project('p2', 'suelto')],
    });
    const table = await screen.findByRole('table', { name: 'Proyectos' });
    await within(table).findByRole('link', { name: 'en-tesis' });
    await user.click(screen.getByRole('tab', { name: 'Sin workspace' }));
    expect(within(table).queryByRole('link', { name: 'en-tesis' })).not.toBeInTheDocument();
    expect(within(table).getByRole('link', { name: 'suelto' })).toBeInTheDocument();
  });

  it('an empty table explains itself and offers the first actions', async () => {
    renderAt('/projects', { projects: [] });
    const table = await screen.findByRole('table', { name: 'Proyectos' });
    expect(await within(table).findByText('Aún no hay proyectos')).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Crear el primer proyecto' })).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Registrar una carpeta existente' })).toBeInTheDocument();
  });

  it('selecting rows swaps the toolbar for bulk actions', async () => {
    const user = userEvent.setup();
    renderAt('/projects', { projects: [project('p1', 'uno'), project('p2', 'dos')] });
    await user.click(await screen.findByRole('checkbox', { name: 'Seleccionar uno' }));
    const bar = screen.getByRole('toolbar', { name: '1 seleccionado' });
    expect(within(bar).getByRole('button', { name: 'Archivar' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Mover a la papelera' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Seleccionar todos' }));
    expect(screen.getByRole('toolbar', { name: '2 seleccionados' })).toBeInTheDocument();
  });

  it('/trash offers restore and a permanent delete that explains files stay on disk', async () => {
    const user = userEvent.setup();
    renderAt('/trash', { projects: [project('p1', 'borrado', { trashedAt: NOW })] });
    expect(await screen.findByRole('heading', { name: 'Papelera', level: 1 })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Vaciar papelera' }));
    const dialog = await screen.findByRole('alertdialog', { name: '¿Eliminar 1 proyecto definitivamente?' });
    expect(within(dialog).getByText(/siguen en disco/)).toBeInTheDocument();
  });

  it('/library is a table (filled in the next phase)', async () => {
    renderAt('/library');
    const table = await screen.findByRole('table', { name: 'Biblioteca' });
    for (const col of ['Clave', 'Tipo', 'Autores', 'Año', 'Título', 'Proyectos']) {
      expect(within(table).getByRole('columnheader', { name: col })).toBeInTheDocument();
    }
  });
});
