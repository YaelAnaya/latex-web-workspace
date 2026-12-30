import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api } from '@/lib/api';
import { useNotificationStore } from '@/components/app/toast/notification-store';
import { toast, useToastStore } from '@/components/app/toast/toast-store';
import { useActivityStore } from '@/stores/activity-store';
import { useCommandStore } from '@/stores/command-store';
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
    spaceId: null as string | null,
    ...extra,
  };
}
const space = (id: string, name: string, projectCount = 0) => ({ id, name, createdAt: NOW, updatedAt: NOW, projectCount });

interface Fixture {
  projects?: ReturnType<typeof project>[];
  spaces?: ReturnType<typeof space>[];
  /** Latest build diagnostics per project id. */
  diagnostics?: Record<string, unknown[]>;
}

function renderAt(path: string, fixture: Fixture = {}) {
  const calls: string[] = [];
  const projects = fixture.projects ?? [];
  const spaces = fixture.spaces ?? [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const url = new URL(req.url);
      calls.push(`${req.method} ${url.pathname}${url.search}`);
      if (url.pathname === '/api/v1/projects' && req.method === 'GET') {
        const status = url.searchParams.get('status') ?? 'all';
        const ws = url.searchParams.get('space');
        const items = projects.filter((p) => {
          if (ws === 'none' ? !!p.spaceId : ws && p.spaceId !== ws) return false;
          if (status === 'active') return !p.archivedAt && !p.trashedAt;
          if (status === 'archived') return !!p.archivedAt && !p.trashedAt;
          if (status === 'trashed') return !!p.trashedAt;
          return true;
        });
        return json({ items, nextCursor: null });
      }
      if (url.pathname === '/api/v1/spaces' && req.method === 'GET') return json({ items: spaces });
      if (url.pathname === '/api/v1/spaces' && req.method === 'POST') {
        const body = (await req.json()) as { name: string };
        return json(space('w-new', body.name), 201);
      }
      const one = /^\/api\/v1\/spaces\/([^/]+)$/.exec(url.pathname);
      if (one) return json(spaces.find((w) => w.id === one[1]) ?? space(one[1]!, '?'));
      if (url.pathname === '/api/v1/library/references') return json({ items: [], total: 0, nextCursor: null });
      if (url.pathname === '/api/v1/research/summary') return json({ items: projects.some((p) => p.id === 'p1') ? [{ projectId: 'p1', findings: 2, pending: 1, sessions: 0 }] : [] });
      if (/\/research\/findings$/.test(url.pathname)) return json({ items: [] });
      if (/\/research\/sessions$/.test(url.pathname)) return json({ items: [] });
      if (url.pathname === '/api/v1/git/identity') return json({ identity: null });
      const diag = /^\/api\/v1\/projects\/([^/]+)\/diagnostics$/.exec(url.pathname);
      if (diag) return json({ buildId: 'b1', items: fixture.diagnostics?.[diag[1]!] ?? [], stale: false });
      if (/\/artifacts\/latest$/.test(url.pathname)) return json({ code: 'ARTIFACT_NOT_FOUND', title: 'Not found', status: 404 }, 404);
      if (url.pathname === '/api/v1/projects/batch/lifecycle' && req.method === 'POST') return json({ items: [] });
      if (url.pathname === '/api/v1/projects/batch/space' && req.method === 'POST') return json({ items: [] });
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

beforeEach(() => {
  useShellStore.setState({ sidebarCollapsed: false, sidebarSpaces: 5 });
  useCommandStore.setState({ open: false, newProjectOpen: false, creatingSpace: false });
  useActivityStore.setState({ open: false, filter: 'all', dismissed: new Set() });
  useNotificationStore.setState({ items: [] });
  useToastStore.setState({ toasts: [] });
});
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

  it('/settings redirects to /config, which opens on its first section', async () => {
    const { router } = renderAt('/settings');
    expect(await screen.findByRole('heading', { name: 'Configuración', level: 1 })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/config');
    const nav = screen.getByRole('navigation', { name: 'Secciones' });
    expect(within(nav).getByRole('button', { name: 'Apariencia' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'Apariencia', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Idioma de la interfaz' })).toBeInTheDocument();
  });
});

describe('config', () => {
  it('shows one section at a time, kept in ?s=; ↑/↓ walk the index', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/config?s=agents');
    expect(await screen.findByRole('heading', { name: 'Agentes (MCP)', level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Apariencia', level: 2 })).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Secciones' });
    await user.click(within(nav).getByRole('button', { name: 'Barra lateral' }));
    expect(router.state.location.search).toEqual({ s: 'sidebar' });
    expect(screen.getByRole('group', { name: 'Espacios visibles' })).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    expect(router.state.location.search).toEqual({ s: 'git' });
    expect(within(nav).getByRole('button', { name: 'Git' })).toHaveFocus();
    expect(await screen.findByRole('button', { name: 'Guardar identidad' })).toBeDisabled();
  });

  it('an unknown ?s= falls back to the first section', async () => {
    renderAt('/config?s=table');
    expect(await screen.findByRole('heading', { name: 'Apariencia', level: 2 })).toBeInTheDocument();
  });

  it('the search lists matches from every section; Esc clears it and "Ver" opens the section', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/config');
    const search = await screen.findByRole('searchbox', { name: 'Buscar ajuste' });
    await user.type(search, 'navegador');
    expect(screen.getByRole('status')).toHaveTextContent('Resultados para «navegador»');
    expect(screen.getByRole('region', { name: 'Apariencia' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Git' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    await user.type(search, 'commits');
    await user.click(screen.getByRole('button', { name: 'Ver Git' }));
    expect(router.state.location.search).toEqual({ s: 'git' });
    expect(search).toHaveValue('');
    await user.type(search, 'zzz');
    expect(screen.getByRole('status')).toHaveTextContent('Ningún ajuste coincide con «zzz».');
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

  it('lists up to N spaces and groups the rest under "N more"', async () => {
    const user = userEvent.setup();
    const spaces = ['Artículos', 'Borradores', 'Cursos', 'Datos', 'Estancia', 'Figuras', 'Tesis'].map((n, i) => space(`w${i}`, n, i));
    renderAt('/projects', { spaces });
    const section = await screen.findByRole('region', { name: 'Espacios' });
    await waitFor(() => expect(within(section).getAllByRole('link')).toHaveLength(5));
    await user.click(within(section).getByRole('button', { name: '2 más' }));
    const search = await screen.findByRole('textbox', { name: 'Buscar espacios' });
    await user.type(search, 'tes');
    expect(screen.getByRole('button', { name: /Tesis/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Figuras/ })).not.toBeInTheDocument();
  });

  it('an open space hidden in the overflow is still listed', async () => {
    const spaces = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n, i) => space(`w${i}`, n));
    renderAt('/spaces/w6', { spaces });
    const section = await screen.findByRole('region', { name: 'Espacios' });
    await waitFor(() => expect(within(section).getByRole('link', { name: 'G' })).toHaveAttribute('aria-current', 'page'));
  });

  it('[+] creates a space inline and opens it', async () => {
    const user = userEvent.setup();
    const { router, calls } = renderAt('/projects');
    await user.click(await screen.findByRole('button', { name: 'Nuevo espacio' }));
    await user.type(screen.getByRole('textbox', { name: 'Nombre del espacio' }), 'Tesis{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/spaces/w-new'));
    expect(calls).toContain('POST /api/v1/spaces');
  });
});

describe('root views are tables', () => {
  it('/projects lists active projects only, with space tags, saved views and a paged footer', async () => {
    const { calls } = renderAt('/projects', {
      spaces: [space('w1', 'Tesis', 1)],
      projects: [project('p1', 'capitulo-1', { spaceId: 'w1' }), project('p2', 'viejo', { archivedAt: NOW })],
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

  it('the "No space" view hides projects that belong to one', async () => {
    const user = userEvent.setup();
    renderAt('/projects', {
      spaces: [space('w1', 'Tesis', 1)],
      projects: [project('p1', 'en-tesis', { spaceId: 'w1' }), project('p2', 'suelto')],
    });
    const table = await screen.findByRole('table', { name: 'Proyectos' });
    await within(table).findByRole('link', { name: 'en-tesis' });
    await user.click(screen.getByRole('tab', { name: 'Sin espacio' }));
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

  it('/library is a table (details in library.test.tsx)', async () => {
    renderAt('/library');
    const table = await screen.findByRole('table', { name: 'Biblioteca' });
    for (const col of ['Clave', 'Tipo', 'Autores', 'Año', 'Título', 'Proyectos']) {
      expect(within(table).getByRole('columnheader', { name: col })).toBeInTheDocument();
    }
    expect(await within(table).findByText('La biblioteca está vacía')).toBeInTheDocument();
  });
});

describe('command menu (⌘K) and global keys', () => {
  it('⌘K opens recent projects and actions; typing searches and Enter opens the result', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/projects', { projects: [project('p1', 'tesis-doctoral'), project('p2', 'articulo-icassp')] });
    await screen.findByRole('heading', { name: 'Proyectos', level: 1 });
    act(() => void fireEvent.keyDown(window, { key: 'k', metaKey: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Menú de comandos' });
    expect(within(dialog).getByRole('region', { name: 'Proyectos recientes' })).toHaveTextContent('tesis-doctoral');
    expect(within(dialog).getByRole('option', { name: /Nuevo proyecto/ })).toBeInTheDocument();
    // Views are not listed idle; they are found by typing (accents ignored).
    await user.type(within(dialog).getByRole('combobox'), 'bibliotéca');
    expect(within(dialog).getByRole('option', { name: /Biblioteca/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/library'));
    expect(screen.queryByRole('dialog', { name: 'Menú de comandos' })).not.toBeInTheDocument();
  });

  it('the sidebar "Buscar" row opens the same menu', async () => {
    const user = userEvent.setup();
    renderAt('/projects');
    await user.click(await screen.findByRole('button', { name: /Buscar/ }));
    expect(await screen.findByRole('dialog', { name: 'Menú de comandos' })).toBeInTheDocument();
  });

  it('G B / G P go to a view and N P opens the new-project dialog (outside text fields)', async () => {
    const { router } = renderAt('/projects');
    await screen.findByRole('heading', { name: 'Proyectos', level: 1 });
    act(() => {
      fireEvent.keyDown(document.body, { key: 'g' });
      fireEvent.keyDown(document.body, { key: 'b' });
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/library'));
    act(() => {
      fireEvent.keyDown(document.body, { key: 'n' });
      fireEvent.keyDown(document.body, { key: 'p' });
    });
    expect(await screen.findByRole('dialog', { name: 'Nuevo proyecto' })).toBeInTheDocument();
  });
});

describe('research view', () => {
  it('the sidebar unfolds into the projects with research, and G I leads to the one used last', async () => {
    const user = userEvent.setup();
    localStorage.removeItem('latexws.research.project');
    const { router } = renderAt('/projects', { projects: [project('p1', 'tesis'), project('p2', 'articulo'), project('p3', 'viejo', { archivedAt: NOW })] });
    const list = await screen.findByRole('list', { name: 'Investigación' });
    expect(within(list).getAllByRole('link')).toHaveLength(1);
    await user.click(within(list).getByRole('link', { name: /tesis.*1 por revisar/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p1/research'));
    expect(within(list).getByRole('link', { name: /tesis/ })).toHaveAttribute('aria-current', 'page');
    await user.click(screen.getByRole('button', { name: /^Investigación/ }));
    expect(screen.queryByRole('list', { name: 'Investigación' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Investigación/ }));

    act(() => void router.navigate({ to: '/projects/$projectId/research', params: { projectId: 'p2' } }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p2/research'));
    expect(await within(list).findByRole('link', { name: 'articulo' })).toHaveAttribute('aria-current', 'page');
    // The address changes before the page is there, and it is the page that is remembered.
    await waitFor(() => expect(localStorage.getItem('latexws.research.project')).toContain('p2'));
    act(() => void router.navigate({ to: '/research' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p2/research'));
  });

  it('G I opens it, and it says so when there are no projects', async () => {
    const { router } = renderAt('/projects');
    await screen.findByRole('heading', { name: 'Proyectos', level: 1 });
    act(() => {
      fireEvent.keyDown(document.body, { key: 'g' });
      fireEvent.keyDown(document.body, { key: 'i' });
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/research'));
    expect(await screen.findByText('Aún no hay proyectos')).toBeInTheDocument();
  });
});

describe('right-click menus', () => {
  it('a project row offers the same actions as its ••• menu', async () => {
    const { calls } = renderAt('/projects', { projects: [project('p1', 'tesis-doctoral')] });
    const table = await screen.findByRole('table', { name: 'Proyectos' });
    const row = await within(table).findByRole('row', { name: /tesis-doctoral/ });
    fireEvent.contextMenu(row);
    const menu = await screen.findByRole('menu');
    for (const name of ['Abrir', 'Ajustes del proyecto', 'Mover a espacio', 'Archivar', 'Mover a la papelera']) expect(within(menu).getByRole('menuitem', { name })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Archivar' }));
    await waitFor(() => expect(calls).toContain('POST /api/v1/projects/batch/lifecycle'));
  });

  it('a space row can be renamed from its right-click menu', async () => {
    const user = userEvent.setup();
    renderAt('/projects', { spaces: [space('w1', 'Tesis', 2)] });
    const section = await screen.findByRole('region', { name: 'Espacios' });
    fireEvent.contextMenu(await within(section).findByRole('link', { name: 'Tesis' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Renombrar' }));
    expect(await screen.findByRole('textbox', { name: 'Nombre del espacio' })).toHaveValue('Tesis');
  });
});

describe('status bar and activity stack', () => {
  const diagnostic = (severity: string, message: string, raw: string, line: number) => ({
    source: 'build',
    severity,
    message,
    raw,
    path: 'chapters/intro.tex',
    range: { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 1 } },
    stale: false,
  });

  it('sums every project\'s latest build problems and explains them in plain language', async () => {
    const user = userEvent.setup();
    renderAt('/projects', {
      projects: [project('p1', 'tesis-doctoral'), project('p2', 'informe')],
      diagnostics: {
        p1: [diagnostic('error', 'Undefined control sequence.', 'l.42 Como muestra \\citep', 42)],
        p2: [diagnostic('warning', "Citation `knuth1984' on page 3 undefined on input line 9.", '', 9), diagnostic('info', 'ignored', '', 1)],
      },
    });
    const bar = await screen.findByRole('contentinfo', { name: 'Barra de estado' });
    const problems = await within(bar).findByRole('button', { name: /1 error.*1 advertencia/ });
    expect(within(bar).getByRole('button', { name: /Servidor local/ })).toBeInTheDocument();
    expect(within(bar).getByText('vtest')).toBeInTheDocument();

    await user.click(problems);
    expect(problems).toHaveAttribute('aria-expanded', 'true');
    const stack = screen.getByRole('region', { name: 'Actividad' });
    expect(within(stack).getByRole('button', { name: /^Problemas/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(stack).getByText('Comando no definido: \\citep')).toBeInTheDocument();
    expect(within(stack).getByText('Cita sin definir: knuth1984')).toBeInTheDocument();
    expect(within(stack).getAllByText('chapters/intro.tex')).toHaveLength(2);
    expect(within(stack).getByText(':42')).toBeInTheDocument();
    expect(within(stack).getAllByRole('link', { name: 'Abrir proyecto' })[0]).toHaveAttribute('href', '/projects/p1');

    await user.click(within(stack).getAllByRole('button', { name: 'Descartar' })[0]!);
    expect(within(stack).queryByText('Comando no definido: \\citep')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Actividad' })).not.toBeInTheDocument();
    expect(problems).toHaveFocus();
  });

  it('keeps every toast as a notice: unread count, the card with its project, dismiss', async () => {
    const user = userEvent.setup();
    renderAt('/projects');
    const bar = await screen.findByRole('contentinfo', { name: 'Barra de estado' });
    act(() => {
      toast({ tone: 'success', title: 'Compilado', description: '4,2 s', scope: 'tesis-doctoral' });
    });
    await user.click(await within(bar).findByRole('button', { name: /1 nueva/ }));
    const stack = screen.getByRole('region', { name: 'Actividad' });
    expect(within(stack).getByText('Compilado')).toBeInTheDocument();
    expect(within(stack).getByText('tesis-doctoral · 4,2 s')).toBeInTheDocument();
    // Opening the stack folds the live toasts into it.
    expect(useToastStore.getState().toasts).toHaveLength(0);
    await user.click(within(stack).getByRole('button', { name: 'Descartar' }));
    expect(within(stack).getByText('Estás al día.')).toBeInTheDocument();
  });
});
