import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { useNotificationStore } from '@/components/app/toast/notification-store';
import { useToastStore } from '@/components/app/toast/toast-store';
import { api } from '@/lib/api';
import { useActivityStore } from '@/stores/activity-store';
import { useCommandStore } from '@/stores/command-store';
import { useShellStore } from '@/stores/shell-store';

// Radix menus need ResizeObserver and pointer-capture APIs that jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

const NOW = '2026-12-12T10:00:00Z';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, code: string, detail = code) =>
  new Response(JSON.stringify({ type: 'about:blank', title: code, status, detail, code, requestId: 'r1', retryable: false }), { status, headers: { 'content-type': 'application/problem+json' } });

function project(id: string, name: string) {
  return {
    id,
    rootRelativePath: name,
    displayName: name,
    trusted: true,
    createdAt: NOW,
    lastOpenedAt: NOW,
    rootAvailable: true,
    settings: { rootTex: 'main.tex', engine: 'pdflatex', autoBuild: false, autoSave: false, debounceMs: 800, timeoutSeconds: 120 },
    archivedAt: null,
    trashedAt: null,
    workspaceId: null,
  };
}

interface FakeRef {
  id: string;
  citekey: string;
  entryType: string;
  fields: { name: string; value: string }[];
  author: string | null;
  title: string | null;
  year: string | null;
  doi: string | null;
  projects: string[];
}

const PROJECTS = [project('p1', 'tesis-doctoral'), project('p2', 'articulo-icassp')];

function reference(id: string, citekey: string, over: Partial<FakeRef> = {}): FakeRef {
  return {
    id,
    citekey,
    entryType: 'article',
    fields: [
      { name: 'author', value: `{${over.author ?? 'Ann Smith'}}` },
      { name: 'title', value: `{${over.title ?? `Title of ${citekey}`}}` },
      { name: 'year', value: `{${over.year ?? '2020'}}` },
    ],
    author: 'Ann Smith',
    title: `Title of ${citekey}`,
    year: '2020',
    doi: null,
    projects: [],
    ...over,
  };
}

const dto = (r: FakeRef) => {
  const { projects, ...rest } = r;
  return { ...rest, projectCount: projects.length, createdAt: NOW, updatedAt: NOW };
};

function renderLibrary(refs: FakeRef[]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const store = new Map(refs.map((r) => [r.id, r]));
  const replies: { put?: () => Response } = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const url = new URL(req.url);
      const text = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      calls.push({ method: req.method, path: `${url.pathname}${url.search}`, body });
      const p = url.pathname;
      if (p === '/api/v1/projects' && req.method === 'GET') return json({ items: PROJECTS, nextCursor: null });
      if (p === '/api/v1/workspaces') return json({ items: [] });
      if (p === '/api/v1/library/references' && req.method === 'GET') {
        const items = [...store.values()].sort((a, b) => a.citekey.localeCompare(b.citekey)).map(dto);
        return json({ items, total: items.length, nextCursor: null });
      }
      if (p === '/api/v1/library/references/batch/usage') {
        const { referenceIds, projectId } = body as { referenceIds: string[]; projectId: string };
        for (const id of referenceIds) store.get(id)!.projects.push(projectId);
        return json({ items: referenceIds.map((id) => dto(store.get(id)!)) });
      }
      const one = /^\/api\/v1\/library\/references\/([^/]+)$/.exec(p);
      if (one) {
        const ref = store.get(one[1]!);
        if (!ref) return problem(404, 'REFERENCE_NOT_FOUND');
        if (req.method === 'GET') return json({ ...dto(ref), projects: ref.projects.map((id) => ({ id, displayName: PROJECTS.find((x) => x.id === id)!.displayName })) });
        if (req.method === 'DELETE') {
          store.delete(ref.id);
          return new Response(null, { status: 204 });
        }
        if (req.method === 'PUT') {
          if (replies.put) return replies.put();
          const bibtex = (body as { bibtex: string }).bibtex;
          ref.citekey = /@\w+\{([^,]+),/.exec(bibtex)![1]!;
          ref.fields = [...bibtex.matchAll(/^\s+(\w+) = (.*),$/gm)].map((m) => ({ name: m[1]!, value: m[2]! }));
          return json(dto(ref));
        }
      }
      if (p === '/api/v1/library/import/preview') {
        return json({
          items: [
            { citekey: 'nuevo2024', entryType: 'article', title: 'Nuevo', status: 'new', existingId: null, reason: null },
            { citekey: 'smith2020', entryType: 'article', title: 'Igual', status: 'identical', existingId: 'r1', reason: null },
            { citekey: 'doe2019', entryType: 'book', title: 'Otro contenido', status: 'conflict', existingId: 'r2', reason: 'citekey' },
          ],
          warnings: [{ kind: 'malformed', message: 'x', line: 12, key: null, reason: 'expected-comma' }],
        });
      }
      if (p === '/api/v1/library/import') {
        const resolutions = (body as { resolutions: Record<string, string> }).resolutions;
        const replaced = Object.values(resolutions).filter((r) => r === 'replace').length;
        return json({ created: 1, replaced, skipped: 2 - replaced });
      }
      if (/\/diagnostics$/.test(p)) return json({ buildId: null, items: [], stale: false });
      if (/\/artifacts\/latest$/.test(p)) return problem(404, 'ARTIFACT_NOT_FOUND');
      if (p === '/api/v1/git/identity') return json({ identity: null });
      return json({ status: 'ok', version: 'test', ready: true });
    }),
  );
  const queryClient = createAppQueryClient();
  const router = createAppRouter({ queryClient, api }, createMemoryHistory({ initialEntries: ['/library'] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { calls, writes, store, replies };
}

const SAMPLE = () => [
  reference('r1', 'smith2020', { projects: ['p1'] }),
  reference('r2', 'doe2019', { author: 'Juan Pérez', title: 'Métodos numéricos', year: '2019', entryType: 'book' }),
  reference('r3', 'knuth1984', { author: 'Donald E. Knuth', title: 'The TeXbook', year: '1984', projects: ['p1', 'p2'] }),
];

beforeEach(() => {
  useShellStore.setState({ sidebarCollapsed: false, sidebarWorkspaces: 5 });
  useCommandStore.setState({ open: false, newProjectOpen: false, creatingWorkspace: false });
  useActivityStore.setState({ open: false, filter: 'all', dismissed: new Set() });
  useNotificationStore.setState({ items: [] });
  useToastStore.setState({ toasts: [] });
});
afterEach(() => vi.unstubAllGlobals());

async function table() {
  const t = await screen.findByRole('table', { name: 'Biblioteca' });
  await within(t).findByText('smith2020');
  return t;
}
const rowOf = (t: HTMLElement, key: string) => within(t).getByText(key).closest('tr')!;

describe('/library', () => {
  it('lists the references with key, title, authors, year, type and projects; tabs and accent-insensitive search', async () => {
    renderLibrary(SAMPLE());
    const t = await table();
    for (const col of ['Clave', 'Título', 'Autores', 'Año', 'Tipo', 'Proyectos']) expect(within(t).getByRole('columnheader', { name: col })).toBeInTheDocument();
    const knuth = rowOf(t, 'knuth1984');
    expect(knuth).toHaveTextContent('The TeXbook');
    expect(knuth).toHaveTextContent('Donald E. Knuth');
    expect(knuth).toHaveTextContent('1984');
    expect(within(knuth).getByText('2')).toHaveAttribute('title', 'Usada en 2 proyectos');
    expect(within(t).getAllByRole('row')).toHaveLength(4); // header + 3, sorted by key
    expect(within(t).getAllByRole('row')[1]).toHaveTextContent('doe2019');

    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /Sin usar/ }));
    expect(within(t).getAllByRole('row')).toHaveLength(2);
    expect(within(t).getByText('doe2019')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Todas/ }));
    await user.type(screen.getByRole('searchbox'), 'perez metodos');
    expect(within(t).getAllByRole('row')).toHaveLength(2);
    expect(within(t).getByText('doe2019')).toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'nada');
    expect(within(t).getByText('Ninguna referencia coincide con «nada».')).toBeInTheDocument();
    expect(screen.getByText(/0 de 0 filas/)).toBeInTheDocument();
  });

  it('keeps the illustrated empty state, with Import as its action', async () => {
    renderLibrary([]);
    expect(await screen.findByText('La biblioteca está vacía')).toBeInTheDocument();
    const t = screen.getByRole('table', { name: 'Biblioteca' });
    await userEvent.setup().click(within(t).getByRole('button', { name: 'Importar' }));
    expect(await screen.findByRole('dialog', { name: 'Importar referencias' })).toBeInTheDocument();
  });

  it('opens the inspector on a row: metadata, projects that use it, BibTeX edited with PUT', async () => {
    const { writes } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(rowOf(t, 'smith2020')).getByText('Title of smith2020'));
    const inspector = await screen.findByRole('complementary', { name: 'Detalle de la referencia' });
    expect(within(inspector).getByRole('heading', { name: 'smith2020' })).toBeInTheDocument();
    expect(await within(inspector).findByRole('link', { name: 'tesis-doctoral' })).toHaveAttribute('href', '/projects/p1');
    const editor = within(inspector).getByRole('textbox', { name: 'BibTeX' });
    expect(editor).toHaveValue('@article{smith2020,\n  author = {Ann Smith},\n  title = {Title of smith2020},\n  year = {2020},\n}\n');
    const save = within(inspector).getByRole('button', { name: 'Guardar' });
    expect(save).toBeDisabled();

    fireEvent.change(editor, { target: { value: '@article{smith2020b,\n  title = {Nuevo título},\n}\n' } });
    await user.click(save);
    await waitFor(() => expect(writes()).toContainEqual({ method: 'PUT', path: '/api/v1/library/references/r1', body: { bibtex: '@article{smith2020b,\n  title = {Nuevo título},\n}\n' } }));
    // The table follows the new key and the editor shows the stored text again (not dirty).
    expect(await within(t).findByText('smith2020b')).toBeInTheDocument();
    await waitFor(() => expect(within(inspector).getByRole('button', { name: 'Guardar' })).toBeDisabled());
  });

  it('shows a Spanish message when the new key is taken, and keeps the draft', async () => {
    const { replies } = renderLibrary(SAMPLE());
    replies.put = () => problem(409, 'REFERENCE_CITEKEY_TAKEN', 'Citekey taken');
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(rowOf(t, 'doe2019')).getByText('Métodos numéricos'));
    const inspector = await screen.findByRole('complementary', { name: 'Detalle de la referencia' });
    const editor = await within(inspector).findByRole('textbox', { name: 'BibTeX' });
    fireEvent.change(editor, { target: { value: '@book{knuth1984, title={x}}' } });
    await user.click(within(inspector).getByRole('button', { name: 'Guardar' }));
    expect(await within(inspector).findByRole('alert')).toHaveTextContent('Ya hay una referencia con esa clave en la biblioteca.');
    expect(editor).toHaveValue('@book{knuth1984, title={x}}');
  });

  it('deletes from the row menu after confirming', async () => {
    const { writes } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    fireEvent.contextMenu(rowOf(t, 'knuth1984'));
    await user.click(await screen.findByRole('menuitem', { name: 'Eliminar' }));
    const dialog = await screen.findByRole('alertdialog', { name: '¿Eliminar «knuth1984» de la biblioteca?' });
    expect(dialog).toHaveTextContent('Se usa en 2 proyectos.');
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(writes()).toContainEqual({ method: 'DELETE', path: '/api/v1/library/references/r3', body: null }));
    await waitFor(() => expect(within(t).queryByText('knuth1984')).not.toBeInTheDocument());
  });

  it('uses the selected references in a project with ONE batch request', async () => {
    const { writes } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(t).getByRole('checkbox', { name: 'Seleccionar doe2019' }));
    await user.click(within(t).getByRole('checkbox', { name: 'Seleccionar knuth1984' }));
    const bar = screen.getByRole('toolbar', { name: '2 seleccionados' });
    await user.click(within(bar).getByRole('button', { name: 'Usar en proyecto' }));
    await user.click(await screen.findByRole('menuitem', { name: 'articulo-icassp' }));
    await waitFor(() =>
      expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/library/references/batch/usage', body: { referenceIds: ['r2', 'r3'], projectId: 'p2', used: true } }]),
    );
    expect(await screen.findByText('2 referencias en uso en «articulo-icassp»')).toBeInTheDocument();
  });
});

describe('import', () => {
  it('previews new / identical / conflict, applies the chosen resolutions all at once and shows the result', async () => {
    const { writes } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    await table();
    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar referencias' });
    const review = within(dialog).getByRole('button', { name: 'Revisar' });
    expect(review).toBeDisabled();
    const bib = '@article{nuevo2024, title={Nuevo}}\n@article{smith2020, title={Igual}}\n@book{doe2019, title={Otro contenido}}\n';
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'BibTeX' }), { target: { value: bib } });
    await user.click(review);

    const items = await within(dialog).findByRole('list', { name: 'Entradas del archivo' });
    expect(within(dialog).getByText('1 nueva')).toBeInTheDocument();
    expect(within(dialog).getByText('1 idéntica')).toBeInTheDocument();
    expect(within(dialog).getByText('1 en conflicto')).toBeInTheDocument();
    expect(within(items).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringContaining('Nuevanuevo2024'),
      expect.stringContaining('Ya está en la biblioteca'),
      expect.stringContaining('La clave ya existe con otro contenido'),
    ]);
    // Conflicts are skipped unless resolved.
    const resolution = within(items).getByRole('radiogroup', { name: 'Qué hacer con «doe2019»' });
    expect(within(resolution).getByRole('radio', { name: 'Omitir' })).toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Importar 1 referencia' })).toBeEnabled();
    await user.click(within(resolution).getByRole('radio', { name: 'Reemplazar' }));
    await user.click(within(dialog).getByRole('button', { name: '1 aviso' }));
    expect(within(dialog).getByText('Línea 12: entrada mal formada; no se importa.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Importar 2 referencias' }));
    expect(await within(dialog).findByText('1 referencia añadida · 1 reemplazada · 1 omitida')).toBeInTheDocument();
    expect(writes()).toEqual([
      { method: 'POST', path: '/api/v1/library/import/preview', body: { bibtex: bib } },
      { method: 'POST', path: '/api/v1/library/import', body: { bibtex: bib, resolutions: { doe2019: 'replace' } } },
    ]);
    await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reads an uploaded .bib file into the box', async () => {
    renderLibrary(SAMPLE());
    const user = userEvent.setup();
    await table();
    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar referencias' });
    const file = new File(['\uFEFF@misc{subido, title={Desde archivo}}\n'], 'refs.bib', { type: 'text/x-bibtex' });
    await user.upload(within(dialog).getByLabelText('Elegir archivo .bib', { selector: 'input' }), file);
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'BibTeX' })).toHaveValue('@misc{subido, title={Desde archivo}}\n'));
    expect(within(dialog).getByText(/refs\.bib ·/)).toBeInTheDocument();
  });
});
