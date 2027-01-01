import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { api } from '@/lib/api';
import { safeLocalStorage } from '@/lib/storage';

const NOW = '2026-07-22T10:00:00Z';
const project = (id: string, name: string) => ({
  id, rootRelativePath: name, displayName: name, trusted: true, createdAt: NOW, lastOpenedAt: NOW, rootAvailable: true, archivedAt: null, trashedAt: null, spaceId: null,
  settings: { rootTex: 'main.tex', engine: 'pdflatex', autoBuild: false, autoSave: false, debounceMs: 800, timeoutSeconds: 120 },
});
const finding = (id: string, over: Record<string, unknown>) => ({ id, projectId: 'p1', kind: 'source', status: 'pending', referenceId: 'r1', citekey: 'doe2024', statement: id, dimension: 'Latencia', quote: '', locator: '', sections: {}, counterSearch: '', evidenceIds: [], createdAt: NOW, ...over });

function renderAt(path: string, { fail = false, noSummary = false } = {}) {
  const findings = [
    finding('review', { kind: 'review', dimension: '', statement: 'Mide un modelo', coverage: 'partial', sections: { problem: 'Es lento. (p. 1)', results: 'Latencia: 3 ms. placa A (p. 4, §2)' } }),
    finding('e1', { statement: 'Tarda 3 ms', quote: 'takes 3 ms', locator: 'p. 4' }),
    finding('e2', { statement: 'Gasta poco', dimension: 'Energía', referenceId: 'r2', citekey: 'abe2020', kind: 'interpretation', status: 'accepted' }),
    finding('g1', { kind: 'gap', referenceId: null, citekey: null, dimension: '', statement: 'Nadie mide energía', counterSearch: 'q', evidenceIds: ['e1'] }),
  ];
  const decided: string[] = [];
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const { pathname } = new URL(req.url);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      asked.push(pathname);
      const decision = /findings\/([^/]+)\/decision$/.exec(pathname);
      if (decision) {
        if (fail) return json({ code: 'FINDING_NOT_FOUND', title: 'Not found', status: 404 }, 404);
        const { status } = (await req.json()) as { status: string };
        decided.push(`${decision[1]}:${status}`);
        const f = findings.find((x) => x.id === decision[1])!;
        f.status = status;
        return json(f);
      }
      const projects = [project('p1', 'tesis'), project('p2', 'articulo')];
      if (pathname === '/api/v1/projects') return json({ items: projects, nextCursor: null });
      const one = /^\/api\/v1\/projects\/([^/]+)$/.exec(pathname);
      if (one) return json(projects.find((p) => p.id === one[1]));
      if (pathname === '/api/v1/research/summary' && noSummary) return json({ code: 'NOT_FOUND', title: 'Not found', status: 404 }, 404);
      if (pathname === '/api/v1/research/summary') return json({ items: [{ projectId: 'p1', findings: 4, pending: findings.filter((f) => f.status === 'pending').length, sessions: 0 }] });
      if (/\/research\/findings$/.test(pathname)) return json({ items: pathname.includes('/p1/') ? findings.map((f) => ({ ...f })) : [] });
      if (/references$|sessions$|spaces$/.test(pathname)) return json({ items: [], total: 0, nextCursor: null });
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
  return { router, decided, asked, user: userEvent.setup() };
}

const article = (name: string) => screen.findByRole('complementary', { name });
const detail = () => screen.findByRole('complementary', { name: 'Detalle' });

describe('research of a project', () => {
  beforeEach(() => {
    localStorage.clear();
    // It also keeps a copy in memory.
    safeLocalStorage.removeItem('latexws.research.project');
    for (const key of ['articles.p1', 'heights.p1', 'widths']) safeLocalStorage.removeItem(`latexws.view.research.matrix.${key}`);
    // Radix measures its menus and tooltips; jsdom has no layout.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  it('lists the articles, and a decision is saved, counted in the sidebar and undone', async () => {
    const { user, decided, router } = renderAt('/projects/p1/research');
    const table = await screen.findByRole('table', { name: 'Artículos' });
    await user.click(await within(table).findByRole('row', { name: /doe2024/ }));
    await waitFor(() => expect(router.state.location.search).toEqual({ open: 'r1' }));
    expect(router.state.location.pathname).toBe('/projects/p1/research');
    await user.click(await screen.findByRole('button', { name: 'Marcar como comprobado: Tarda 3 ms' }));
    await waitFor(() => expect(decided).toEqual(['e1:accepted']));
    const tree = screen.getByRole('list', { name: 'Investigación' });
    expect(await within(tree).findByRole('link', { name: /tesis.*2 por revisar/ })).toHaveAttribute('aria-current', 'page');
    await user.click(screen.getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => expect(decided).toEqual(['e1:accepted', 'e1:pending']));
    expect(await within(tree).findByRole('link', { name: /tesis.*3 por revisar/ })).toBeInTheDocument();
  });

  it('puts a decision back when it could not be saved, and says why', async () => {
    const { user } = renderAt('/projects/p1/research?open=r1', { fail: true });
    await user.click(await screen.findByRole('button', { name: 'Marcar como comprobado: Tarda 3 ms' }));
    expect(await screen.findByText('Ya no existe.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Marcar como comprobado: Tarda 3 ms' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deshacer' })).not.toBeInTheDocument();
  });

  it('a gap is accepted only after its evidence is checked', async () => {
    const { user, decided } = renderAt('/projects/p1/research?view=gaps&finding=g1');
    const pane = await detail();
    expect(within(pane).getByRole('button', { name: 'Aceptar la brecha' })).toBeDisabled();
    await user.click(within(pane).getByRole('button', { name: 'Marcar como comprobado: Tarda 3 ms' }));
    await waitFor(() => expect(within(pane).getByRole('button', { name: 'Aceptar la brecha' })).toBeEnabled());
    await user.click(within(pane).getByRole('button', { name: 'Aceptar la brecha' }));
    await waitFor(() => expect(decided).toEqual(['e1:accepted', 'g1:accepted']));
  });

  it('changes the section from its tab and the project from the menu, and an old address with a finding opens its article', async () => {
    const { user, router } = renderAt('/projects/p1/research?view=reviews&finding=e1');
    expect(await article('doe2024')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'doe2024' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Vista: Artículos' }));
    expect(screen.getAllByRole('menuitemradio').map((x) => x.textContent)).toEqual(['Artículos2', 'Artículos por revisar1', 'Artículos sin leer completos2']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('tab', { name: /^Matriz/ }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Matriz/ })).toHaveFocus());
    expect(await screen.findByRole('table', { name: 'Matriz' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Proyecto: tesis. Cambiar' }));
    await user.click(await screen.findByRole('menuitem', { name: 'articulo' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p2/research'));
    expect(router.state.location.search).toEqual({ view: 'matrix' });
    expect(await screen.findByText(/Aún no hay evidencia que comparar/)).toBeInTheDocument();
  });

  it('/research shows the articles without the totals, and does not ask again and again', async () => {
    const { asked } = renderAt('/research', { noSummary: true });
    expect(await screen.findByRole('row', { name: /doe2024/ })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked.filter((x) => x === '/api/v1/research/summary').length).toBeLessThan(5);
    expect(asked.filter((x) => x.endsWith('/research/findings')).length).toBeLessThan(5);
  });

  it('the summary shows when asked for and leads to each view', async () => {
    const { user } = renderAt('/projects/p1/research');
    const button = await screen.findByRole('button', { name: 'Resumen' });
    await screen.findByRole('row', { name: /doe2024/ });
    expect(screen.queryByRole('complementary', { name: 'Detalle' })).not.toBeInTheDocument();
    await user.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(within(await detail()).getByRole('button', { name: /Evidencias comprobadas.*1 de 2/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Detalle' })).not.toBeInTheDocument();
    expect(button).toHaveFocus();

    await user.click(button);
    await user.click(within(await detail()).getByRole('button', { name: /^Brechas/ }));
    expect(await screen.findByRole('table', { name: 'Brechas' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Brechas/ })).toHaveFocus());
  });

  it('an article reads by parts over the table, and what is folded stays so in the next one', async () => {
    const { user } = renderAt('/projects/p1/research?open=r1');
    const panel = await article('doe2024');
    expect(within(await within(panel).findByRole('region', { name: 'Resultados' })).getByRole('row', { name: /Latencia 3 ms.*placa A.*p\.\s4$/ })).toBeInTheDocument();
    // What was not written has no part.
    expect(within(panel).getAllByRole('region').map((x) => x.getAttribute('aria-label'))).toEqual(['Problema', 'Resultados', 'Evidencia']);
    expect(within(panel).getByText('takes 3 ms')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Evidencia' }));
    expect(within(panel).queryByText('takes 3 ms')).not.toBeInTheDocument();
    await user.click(screen.getByRole('row', { name: /abe2020/ }));
    const other = await article('abe2020');
    expect(within(other).getByText('Este artículo aún no tiene lectura.')).toBeInTheDocument();
    expect(within(other).getByRole('button', { name: 'Evidencia' })).toHaveAttribute('aria-expanded', 'false');
    await user.click(within(other).getByRole('button', { name: 'Desplegar todo' }));
    await user.click(within(other).getByRole('button', { name: 'Plegar todo' }));
    expect(within(other).queryByText('Gasta poco')).not.toBeInTheDocument();
  });

  it('previous and next walk the table as it is sorted, and closing goes back to the row', async () => {
    const { user, router } = renderAt('/projects/p1/research');
    await screen.findByRole('row', { name: /doe2024/ });
    await user.click(screen.getByRole('button', { name: /^Clave/ }));
    await user.click(screen.getByRole('row', { name: /doe2024/ }));
    expect(within(await article('doe2024')).getByText('1 de 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await article('abe2020')).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.getByRole('row', { name: /abe2020/ })).toHaveFocus();
  });

  it('goes on from its place when the last decision takes the article out of the list', async () => {
    const { user } = renderAt('/projects/p1/research?view=pending&open=r1');
    const panel = await article('doe2024');
    await user.click(await within(panel).findByRole('button', { name: 'Marcar como comprobado: Tarda 3 ms' }));
    await user.click(within(panel).getByRole('button', { name: 'Marcar como comprobado: Mide un modelo' }));
    await waitFor(() => expect(screen.queryByRole('row', { name: /doe2024/ })).not.toBeInTheDocument());
    expect(await article('doe2024')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Deshacer' }));
    expect(await screen.findByRole('row', { name: /doe2024/ })).toBeInTheDocument();
  });

  it('the arrows walk the sections', async () => {
    const { user, router } = renderAt('/projects/p1/research?view=matrix');
    (await screen.findByRole('tab', { name: /^Matriz/ })).focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'gaps' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Brechas/ })).toHaveFocus());
  });

  it('the matrix puts the articles side by side, and its actions come only when they are needed', async () => {
    const { user, decided } = renderAt('/projects/p1/research?view=matrix');
    const table = await screen.findByRole('table', { name: 'Matriz' });
    expect(within(table).getAllByRole('columnheader').map((x) => x.textContent)).toEqual(['abe2020abe2020', 'doe2024doe2024']);
    expect(within(table).getAllByRole('rowheader').map((x) => x.textContent)).toEqual(['Energía', 'Latencia']);
    expect(within(table).getAllByText('Sin evidencia')).toHaveLength(2);
    expect(within(table).queryByRole('button', { name: /^(Marcar|Descartar|Volver)/ })).not.toBeInTheDocument();
    expect(screen.queryByText('“takes 3 ms”')).not.toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: 'Por revisar. Acciones: Tarda 3 ms' }));
    await user.click(within(table).getByRole('button', { name: 'Cita: Tarda 3 ms' }));
    expect(within(table).getByText('“takes 3 ms”')).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: 'Marcar como comprobado: Tarda 3 ms' }));
    await waitFor(() => expect(decided).toEqual(['e1:accepted']));
    expect(await within(table).findByRole('button', { name: 'Comprobado. Acciones: Tarda 3 ms' })).toBeInTheDocument();
  });

  it('dismissing the last evidence of an article keeps its column and its line, and the keyboard goes on', async () => {
    const { user, decided } = renderAt('/projects/p1/research?view=matrix');
    const table = await screen.findByRole('table', { name: 'Matriz' });
    act(() => within(table).getByRole('button', { name: /Acciones: Tarda 3 ms/ }).focus());
    await user.tab();
    await user.tab();
    expect(within(table).getByRole('button', { name: 'Descartar: Tarda 3 ms' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(decided).toEqual(['e1:rejected']));
    await waitFor(() => expect(within(table).queryByText('Tarda 3 ms')).not.toBeInTheDocument());
    expect(within(table).getAllByRole('columnheader')).toHaveLength(2);
    expect(within(table).getAllByRole('rowheader').map((x) => x.textContent)).toEqual(['Energía', 'Latencia']);
    await waitFor(() => expect(within(table).getByRole('button', { name: /Acciones: Gasta poco/ })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(await within(table).findByText('Tarda 3 ms')).toBeInTheDocument();
  });

  it('the matrix remembers its articles in each project and the height of its lines', async () => {
    const { user } = renderAt('/projects/p1/research?view=matrix');
    await user.click(await screen.findByRole('button', { name: 'Elegir artículos' }));
    await user.click(await screen.findByRole('checkbox', { name: /abe2020/ }));
    await user.keyboard('{Escape}');
    const table = screen.getByRole('table', { name: 'Matriz' });
    expect(within(table).getAllByRole('columnheader').map((x) => x.textContent)).toEqual(['doe2024doe2024']);
    const height = within(table).getByRole('separator', { name: 'Alto de Latencia' });
    act(() => height.focus());
    await user.keyboard('{ArrowDown}');
    expect(height).toHaveAttribute('aria-valuetext', '28 px');
    await user.keyboard('{Enter}');
    expect(height).toHaveAttribute('aria-valuetext', 'El de su texto');
    expect(safeLocalStorage.getItem('latexws.view.research.matrix.articles.p1')).toBe('["r1"]');
    await user.click(within(table).getByRole('button', { name: 'Quitar doe2024' }));
    expect(await screen.findByText('Elige al menos un artículo para ver su evidencia.')).toBeInTheDocument();
  });

  it('from the matrix, the article opens there and closing goes back to its finding', async () => {
    const { user, router } = renderAt('/projects/p1/research?view=matrix&open=e1');
    await user.click(within(await detail()).getByRole('button', { name: 'doe2024' }));
    expect(await article('doe2024')).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ view: 'matrix', open: 'r1' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'matrix', open: 'e1' }));
    expect(await detail()).toBeInTheDocument();
  });
});
