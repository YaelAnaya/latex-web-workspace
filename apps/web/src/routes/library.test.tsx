import { EditorView } from '@codemirror/view';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

// PDF.js needs a real browser: the text of the first page is given by the file itself.
vi.mock('@/features/library/lib/pdf-text', () => ({
  readPdfText: (file: File) =>
    new Promise((resolve) => {
      const reader = new FileReader(); // jsdom has no File.text()
      reader.onload = () => resolve(reader.result);
      reader.readAsText(file);
    }),
}));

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
    spaceId: null,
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
  collections?: string[];
  tags?: string[];
  favorite?: boolean;
  readingState?: string;
  file?: { originalName: string; sizeBytes: number; addedAt: string; expiresAt: string } | null;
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

const LABELS = {
  collections: [] as { id: string; name: string; parentId?: string; referenceCount: number }[],
  tags: [] as { id: string; name: string; color: string; referenceCount: number }[],
};

const dto = (r: FakeRef) => {
  const { projects, collections = [], tags = [], ...rest } = r;
  return { favorite: false, readingState: 'unread', ...rest, collections: collections.map((id) => ({ id, name: LABELS.collections.find((c) => c.id === id)!.name })), tags: tags.map((id) => LABELS.tags.find((x) => x.id === id)!), projectCount: projects.length, projects: projects.map((id) => ({ id, displayName: PROJECTS.find((x) => x.id === id)!.displayName })), createdAt: NOW, updatedAt: NOW };
};

function renderLibrary(refs: FakeRef[], entry = '/library') {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const store = new Map(refs.map((r) => [r.id, r]));
  const replies: { put?: () => Response; registry?: (url: URL) => Response; classify?: boolean } = {};
  const proposals: Record<string, unknown>[] = [];
  const registry: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const req = typeof input === 'string' ? new Request(input) : input;
      const url = new URL(req.url);
      // The DOI registries the link field asks (ADR-0009): never the app's own API.
      if (url.hostname !== 'localhost') {
        registry.push(url.href);
        return replies.registry ? replies.registry(url) : new Response('Resource not found.', { status: 404 });
      }
      const pdf = /^\/api\/v1\/library\/references\/([^/]+)\/file$/.exec(url.pathname);
      if (pdf || url.pathname === '/api/v1/library/files') {
        calls.push({ method: req.method, path: url.pathname, body: null });
        const targets = pdf ? [store.get(pdf[1]!)!] : [...store.values()];
        const file = req.method === 'PUT' ? { originalName: 'x.pdf', sizeBytes: 1_800_000, addedAt: NOW, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() } : null;
        for (const ref of targets) ref.file = file;
        return file ? json(dto(targets[0]!)) : new Response(null, { status: 204 });
      }
      const text = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      calls.push({ method: req.method, path: `${url.pathname}${url.search}`, body });
      const p = url.pathname;
      if (p === '/api/v1/projects' && req.method === 'GET') return json({ items: PROJECTS, nextCursor: null });
      if (p === '/api/v1/spaces') return json({ items: [] });
      if (p === '/api/v1/library/references' && req.method === 'GET') {
        const items = [...store.values()].sort((a, b) => a.citekey.localeCompare(b.citekey)).map(dto);
        return json({ items, total: items.length, nextCursor: null });
      }
      if (p === '/api/v1/library/proposals') return json({ items: proposals.filter((x) => x.status === url.searchParams.get('status')) });
      if (p === '/api/v1/library/proposals/decisions') {
        const { proposalIds, decision, reason } = body as { proposalIds: string[]; decision: string; reason?: string };
        for (const x of proposals) if (proposalIds.includes(x.id as string)) Object.assign(x, { status: `${decision}ed`, decisionReason: reason });
        return json({ items: proposalIds.map((proposalId) => ({ proposalId, status: `${decision}ed`, referenceId: null, code: null })) });
      }
      const decision = /^\/api\/v1\/library\/proposals\/([^/]+)\/(accept|reject)$/.exec(p);
      if (decision) {
        const proposal = proposals.find((x) => x.id === decision[1])!;
        if (decision[2] === 'accept') store.set('r8', reference('r8', proposal.citekey as string));
        return json(Object.assign(proposal, { status: `${decision[2]}ed` }));
      }
      if (p === '/api/v1/library/collections' || p === '/api/v1/library/tags') {
        const list = p.endsWith('tags') ? LABELS.tags : LABELS.collections;
        if (req.method === 'GET') return json({ items: list });
        const made = { id: `new-${list.length}`, referenceCount: 0, ...(body as { name: string; color: string }) };
        list.push(made);
        return json(made, 201);
      }
      if (p === '/api/v1/library/references/batch/organize') {
        const { referenceIds, addCollectionIds = [], addTagIds = [], removeTagIds = [], ...marks } = body as { referenceIds: string[]; addCollectionIds?: string[]; addTagIds?: string[]; removeTagIds?: string[] };
        for (const id of referenceIds) {
          const ref = store.get(id)!;
          Object.assign(ref, marks);
          ref.collections = [...(ref.collections ?? []), ...addCollectionIds];
          ref.tags = [...(ref.tags ?? []), ...addTagIds].filter((x) => !removeTagIds.includes(x));
        }
        return json({ items: referenceIds.map((id) => dto(store.get(id)!)) });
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
        if (req.method === 'GET') return json(dto(ref));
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
      if (p === '/api/v1/library/import/preview' && replies.classify) {
        // Like the server, for one entry: the key first, then the DOI.
        const bibtex = (body as { bibtex: string }).bibtex;
        const citekey = /@\w+\{([^,]+),/.exec(bibtex)![1]!;
        const doi = /doi = \{([^}]+)\}/.exec(bibtex)?.[1] ?? null;
        const refs = [...store.values()];
        const byKey = refs.find((r) => r.citekey.toLowerCase() === citekey.toLowerCase());
        const byDoi = refs.find((r) => r.doi !== null && r.doi === doi);
        const item = { citekey, entryType: 'inproceedings', title: null };
        if (byKey) return json({ items: [{ ...item, status: 'conflict', existingId: byKey.id, reason: 'citekey' }], warnings: [] });
        if (byDoi) return json({ items: [{ ...item, status: 'conflict', existingId: byDoi.id, reason: 'doi' }], warnings: [] });
        return json({ items: [{ ...item, status: 'new', existingId: null, reason: null }], warnings: [] });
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
        store.set('r9', reference('r9', 'nuevo2024'));
        return json({ created: 1, replaced, skipped: 2 - replaced });
      }
      if (/\/diagnostics$/.test(p)) return json({ buildId: null, items: [], stale: false });
      if (/\/artifacts\/latest$/.test(p)) return problem(404, 'ARTIFACT_NOT_FOUND');
      if (p === '/api/v1/git/identity') return json({ identity: null });
      return json({ status: 'ok', version: 'test', ready: true });
    }),
  );
  const queryClient = createAppQueryClient();
  const router = createAppRouter({ queryClient, api }, createMemoryHistory({ initialEntries: [entry] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const writes = () => calls.filter((c) => c.method !== 'GET');
  /** Writes that change the library: the import preview travels as POST but only reads. */
  const changes = () => writes().filter((c) => c.path !== '/api/v1/library/import/preview');
  return { calls, writes, changes, store, replies, proposals, registry, router };
}

const SAMPLE = () => [
  reference('r1', 'smith2020', { projects: ['p1'] }),
  reference('r2', 'doe2019', { author: 'Juan Pérez', title: 'Métodos numéricos', year: '2019', entryType: 'book' }),
  reference('r3', 'knuth1984', { author: 'Donald E. Knuth', title: 'The TeXbook', year: '1984', projects: ['p1', 'p2'] }),
];

beforeEach(() => {
  LABELS.collections.length = 0;
  LABELS.tags.length = 0;
  localStorage.clear();
  useShellStore.setState({ sidebarCollapsed: false, sidebarSpaces: 5 });
  useCommandStore.setState({ open: false, newProjectOpen: false, creatingSpace: false });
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

async function setView(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole('button', { name: /^Vista:/ }));
  await user.click(await screen.findByRole('menuitemradio', { name }));
}
/** Opens "Filtros"; the popover stays open while values are chosen. */
async function openFilters(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Filtros/ }));
  return within(await screen.findByRole('dialog', { name: 'Filtros' }));
}
const keysOf = (t: HTMLElement) => within(t).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[1]!.textContent);

describe('/library', () => {
  it('lists the references with key, title, authors, year, type and projects; views and accent-insensitive search', async () => {
    renderLibrary(SAMPLE());
    const t = await table();
    for (const col of ['Clave', 'Título', 'Autores', 'Año', 'Tipo', 'Proyectos']) expect(within(t).getByRole('columnheader', { name: col })).toBeInTheDocument();
    const knuth = rowOf(t, 'knuth1984');
    expect(knuth).toHaveTextContent('The TeXbook');
    expect(knuth).toHaveTextContent('Donald E. Knuth');
    expect(knuth).toHaveTextContent('1984');
    expect(within(knuth).getByText('2')).toHaveAttribute('title', 'tesis-doctoral, articulo-icassp');
    expect(within(t).getAllByRole('row')).toHaveLength(4); // header + 3, sorted by key
    expect(within(t).getAllByRole('row')[1]).toHaveTextContent('doe2019');

    const user = userEvent.setup();
    await setView(user, /Sin usar/);
    expect(within(t).getAllByRole('row')).toHaveLength(2);
    expect(within(t).getByText('doe2019')).toBeInTheDocument();
    await setView(user, /Todas/);
    await user.type(screen.getByRole('searchbox'), 'perez metodos');
    expect(within(t).getAllByRole('row')).toHaveLength(2);
    expect(within(t).getByText('doe2019')).toBeInTheDocument();
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'nada');
    expect(within(t).getByText('Ninguna referencia coincide con «nada».')).toBeInTheDocument();
    expect(screen.getByText(/0 de 0 filas/)).toBeInTheDocument();
  });

  it('organises a selection: creates a tag, marks some and all, and keeps the filter in the address', async () => {
    LABELS.collections.push({ id: 'c1', name: 'Métodos', referenceCount: 0 });
    const { changes, router } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(rowOf(t, 'smith2020')).getByRole('checkbox'));
    await user.click(within(rowOf(t, 'doe2019')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Organizar' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Organizar' }));
    await user.click(panel.getByRole('checkbox', { name: 'Métodos' }));
    await waitFor(() => expect(panel.getByRole('checkbox', { name: 'Métodos' })).toBeChecked());
    await user.type(panel.getByRole('textbox'), 'TinyML');
    await user.click(panel.getByRole('button', { name: 'Crear la etiqueta «TinyML»' }));
    await waitFor(() => expect(panel.getByRole('checkbox', { name: 'TinyML' })).toBeChecked());
    expect(changes().map((c) => c.body)).toEqual([
      { referenceIds: ['r2', 'r1'], addCollectionIds: ['c1'] },
      { name: 'TinyML', color: 'blue' },
      { referenceIds: ['r2', 'r1'], addTagIds: ['new-0'] },
    ]);
    await user.keyboard('{Escape}');
    await user.click(within(rowOf(t, 'doe2019')).getByRole('checkbox'));
    await user.click(within(rowOf(t, 'knuth1984')).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Organizar' }));
    expect(await screen.findByRole('checkbox', { name: 'TinyML' })).toHaveAttribute('aria-checked', 'mixed');
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');

    const filters = await openFilters(user);
    await user.click(filters.getByRole('checkbox', { name: /^TinyML/ }));
    expect(keysOf(t)).toEqual(['doe2019', 'smith2020']);
    await waitFor(() => expect(router.state.location.search).toEqual({ tag: ['new-0'] }));
  });

  it('opens on the view and filters of its address, and marks a favourite from the pane', async () => {
    const { changes } = renderLibrary([...SAMPLE(), reference('r4', 'fav2021', { favorite: true })], '/library?view=favorites');
    const t = await screen.findByRole('table', { name: 'Biblioteca' });
    await waitFor(() => expect(keysOf(t)).toEqual(['fav2021']));
    const user = userEvent.setup();
    await user.click(within(t).getByText('fav2021'));
    const pane = await screen.findByRole('complementary', { name: 'Detalle de la referencia' });
    await user.selectOptions(within(pane).getByRole('combobox', { name: 'Estado de lectura' }), 'read');
    await user.click(within(pane).getByRole('button', { name: 'Favorita', pressed: true }));
    await waitFor(() => expect(within(t).queryByText('fav2021')).not.toBeInTheDocument());
    expect(changes().map((c) => c.body)).toEqual([{ referenceIds: ['r4'], readingState: 'read' }, { referenceIds: ['r4'], favorite: false }]);
  });

  it('reviews the references an agent proposes: only accepting adds to the library', async () => {
    const { proposals, changes } = renderLibrary(SAMPLE());
    const proposal = (id: string, citekey: string, title: string) => ({
      id, citekey, title, entryType: 'article', author: 'He, Kaiming and others', year: '2016', doi: null, bibtex: `@article{${citekey}}`,
      sources: ['scopus'], sourceUrl: null, note: 'Línea base', clientLabel: 'pliego-research', status: 'pending', createdAt: NOW, decidedAt: null, referenceId: null,
    });
    proposals.push(proposal('a', 'he2016deep', 'Deep Residual Learning'), proposal('b', 'otro2020', 'Otro artículo'));
    const user = userEvent.setup();
    await table();
    await user.click(await screen.findByRole('button', { name: /^Propuestas/ }));
    const t = await screen.findByRole('table', { name: 'Propuestas' });
    expect(keysOf(t)).toEqual(['he2016deep', 'otro2020']);
    await user.click(within(t).getByText('otro2020'));
    const pane = await screen.findByRole('complementary', { name: 'Detalle de la propuesta' });
    expect(within(pane).getByText('Scopus')).toBeInTheDocument();
    expect(within(pane).getByText('Kaiming He et al.')).toBeInTheDocument();
    expect(within(pane).getByText('Línea base')).toBeInTheDocument();
    expect(changes()).toEqual([]);

    // Deciding moves the pane to the next row.
    await user.click(within(pane).getByRole('button', { name: 'Descartar' }));
    expect(await within(pane).findByRole('heading', { name: 'Deep Residual Learning' })).toBeInTheDocument();
    await waitFor(() => expect(keysOf(t)).toEqual(['he2016deep']));
    await user.click(within(pane).getByRole('button', { name: 'Añadir a la biblioteca' }));
    expect(await within(t).findByText(/No hay propuestas pendientes/)).toBeInTheDocument();
    expect(pane).not.toBeInTheDocument();
    expect(changes().map((c) => c.path)).toEqual(['/api/v1/library/proposals/b/reject', '/api/v1/library/proposals/a/accept']);
    await setView(user, /Todas/);
    const library = await screen.findByRole('table', { name: 'Biblioteca' });
    expect(await within(library).findByText('he2016deep')).toBeInTheDocument();
    expect(within(library).queryByText('otro2020')).not.toBeInTheDocument();
  });

  it('resolves a match with the library, decides a selection and sends the reason of a dismissal', async () => {
    const { proposals, changes } = renderLibrary(SAMPLE());
    const base = { entryType: 'article', author: null, year: '2021', doi: null, bibtex: '@article{x}', sources: ['IEEE Xplore'], keywords: [], status: 'pending', createdAt: NOW, projectId: 'p1', projectName: 'tesis-doctoral', verification: 'pending' };
    proposals.push(
      { ...base, id: 'a', citekey: 'smith2021', title: 'Publicado', match: { kind: 'similar', referenceId: 'r1', citekey: 'smith2020', year: '2020', doi: null } },
      { ...base, id: 'b', citekey: 'b2021', title: 'Segundo' },
      { ...base, id: 'c', citekey: 'c2021', title: 'Tercero' },
    );
    const user = userEvent.setup();
    await table();
    await user.click(await screen.findByRole('button', { name: /^Propuestas/ }));
    const t = await screen.findByRole('table', { name: 'Propuestas' });
    await user.click(within(t).getByText('Publicado'));
    const pane = await screen.findByRole('complementary', { name: 'Detalle de la propuesta' });
    expect(within(pane).getByText(/Metadatos sin comprobar/)).toBeInTheDocument();
    await user.click(within(pane).getByRole('button', { name: 'Actualizar smith2020' }));
    await waitFor(() => expect(keysOf(t)).toEqual(['b2021', 'c2021']));

    await user.click(within(t).getByRole('checkbox', { name: 'Seleccionar todos' }));
    const bar = screen.getByRole('toolbar', { name: '2 seleccionados' });
    await user.click(within(bar).getByRole('button', { name: 'Descartar con un motivo' }));
    await user.type(await screen.findByRole('textbox', { name: 'Motivo del descarte' }), 'Fuera de alcance{Enter}');
    expect(await within(t).findByText(/No hay propuestas pendientes/)).toBeInTheDocument();
    expect(changes().map((c) => [c.path, c.body])).toEqual([
      ['/api/v1/library/proposals/a/accept', { resolution: 'replace', referenceId: 'r1', useInProject: true, useCollection: false }],
      ['/api/v1/library/proposals/decisions', { decision: 'reject', proposalIds: ['b', 'c'], useInProject: true, useCollection: true, reason: 'Fuera de alcance' }],
    ]);
  });

  it('filters by values and years, offers only what separates rows, and says which columns are filtered', async () => {
    renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    const panel = await openFilters(user);
    await user.click(within(panel.getByRole('group', { name: 'Proyecto' })).getByRole('checkbox', { name: /articulo-icassp/ }));
    expect(keysOf(t)).toEqual(['knuth1984']);
    expect(panel.getByText('1 de 3')).toBeInTheDocument();
    // Counts follow the other filters: no book is used in that project.
    expect(within(panel.getByRole('group', { name: 'Tipo' })).getByText('Libro').closest('label')).toHaveTextContent('Libro0');
    await user.click(panel.getByRole('button', { name: 'Quitar filtros' }));

    const years = within(panel.getByRole('group', { name: 'Año de publicación' }));
    await user.click(years.getByRole('button', { name: '2019, 1 referencias' }));
    expect(keysOf(t)).toEqual(['doe2019']);
    await user.click(years.getByRole('button', { name: '2020, 1 referencias' }));
    expect(keysOf(t)).toEqual(['doe2019', 'smith2020']);
    await user.keyboard('{Escape}');
    expect(within(t).getByRole('columnheader', { name: 'Año, filtrada' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Filtros ?1$/ })).toBeInTheDocument();
  });

  it('shows the proposals already decided, with their reason, and no filter that has nothing to separate', async () => {
    const { proposals } = renderLibrary(SAMPLE());
    const base = { entryType: 'article', author: null, year: '2021', doi: null, bibtex: '@article{x}', sources: ['scopus'], keywords: [], createdAt: NOW };
    proposals.push({ ...base, id: 'a', citekey: 'a2021', title: 'Una', status: 'pending' }, { ...base, id: 'b', citekey: 'b2021', title: 'Otra', status: 'rejected', decisionReason: 'Fuera de alcance' });
    const user = userEvent.setup();
    await table();
    await setView(user, /Propuestas/);
    const t = await screen.findByRole('table', { name: 'Propuestas' });
    const panel = await openFilters(user);
    expect(panel.getByText(/no hay nada que filtrar/)).toBeInTheDocument();
    await user.click(panel.getByRole('radio', { name: 'Descartadas' }));
    await user.keyboard('{Escape}');
    await user.click(await within(t).findByText('b2021'));
    const pane = await screen.findByRole('complementary', { name: 'Detalle de la propuesta' });
    expect(within(pane).getByText('Motivo: Fuera de alcance')).toBeInTheDocument();
    expect(within(pane).queryByRole('button', { name: 'Añadir a la biblioteca' })).not.toBeInTheDocument();
    expect(within(pane).queryByRole('button', { name: 'Corregir la referencia' })).not.toBeInTheDocument();
  });

  it('sorts by a header, walks the rows with the keyboard and hides columns', async () => {
    renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(t).getByRole('button', { name: 'Año' }));
    expect(keysOf(t)).toEqual(['knuth1984', 'doe2019', 'smith2020']);
    await user.click(within(t).getByRole('button', { name: 'Año' }));
    expect(keysOf(t)).toEqual(['smith2020', 'doe2019', 'knuth1984']);
    expect(within(t).getByRole('columnheader', { name: 'Año' })).toHaveAttribute('aria-sort', 'descending');

    rowOf(t, 'smith2020').focus();
    await user.keyboard('{Enter}{ArrowDown}');
    const pane = await screen.findByRole('complementary', { name: 'Detalle de la referencia' });
    expect(within(pane).getByRole('heading', { name: 'doe2019' })).toBeInTheDocument();
    expect(rowOf(t, 'doe2019')).toHaveAttribute('aria-current', 'true');
    await user.keyboard(' ');
    expect(screen.getByRole('toolbar', { name: '1 seleccionado' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('toolbar', { name: '1 seleccionado' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(pane).not.toBeInTheDocument();

    fireEvent.contextMenu(within(t).getByRole('columnheader', { name: 'Tipo' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Tipo' }));
    expect(within(t).queryByRole('columnheader', { name: 'Tipo' })).not.toBeInTheDocument();
  });

  it('files dropped PDFs under their references: DOI preselects, a title only suggests, nothing is saved before confirming', async () => {
    const { changes } = renderLibrary([
      reference('r1', 'smith2020', { doi: '10.1/abc' }),
      reference('r2', 'garbay2023', { title: 'An Empirical Study of Compressions' }),
      reference('r3', 'zzz1999'),
    ]);
    const user = userEvent.setup();
    const t = await table();
    const pdf = (name: string, text: string) => new File([text], name, { type: 'application/pdf' });
    const files = [pdf('1.pdf', 'doi: 10.1/ABC'), pdf('2.pdf', 'An empirical study of\ncompressions'), new File(['x'], 'notes.txt')];
    fireEvent.drop(t, { dataTransfer: { files, types: ['Files'] } });
    const dialog = await screen.findByRole('dialog', { name: 'PDF temporales' });
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Referencia de 1.pdf' })).toHaveValue('r1'));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    const second = await within(dialog).findByRole('combobox', { name: 'Referencia de 2.pdf' });
    expect(second).toHaveValue('');
    expect(within(dialog).getByText(/El título coincide con garbay2023/)).toBeInTheDocument();
    expect(changes()).toEqual([]);

    const save = within(dialog).getByRole('button', { name: 'Guardar PDF' });
    await user.selectOptions(second, 'r1');
    expect(save).toBeDisabled(); // two PDFs for one reference
    await user.selectOptions(second, 'r2');
    await user.click(save);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(changes().map((c) => [c.method, c.path])).toEqual([
      ['PUT', '/api/v1/library/references/r1/file'],
      ['PUT', '/api/v1/library/references/r2/file'],
    ]);
    expect(await within(t).findByRole('link', { name: 'Abrir el PDF de smith2020' })).toHaveAttribute('href', '/library/r1/read');
    await setView(user, /Sin PDF/);
    expect(within(t).getAllByRole('row')).toHaveLength(2);
    expect(within(t).getByText('zzz1999')).toBeInTheDocument();
  });

  it('adds and removes the PDF of a reference in the inspector', async () => {
    const { changes } = renderLibrary([reference('r1', 'smith2020', { doi: '10.1/abc' })]);
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(rowOf(t, 'smith2020')).getByText('Title of smith2020'));
    const section = within(await screen.findByRole('region', { name: 'PDF' }));
    expect(section.getByRole('link', { name: 'Ir al artículo' })).toHaveAttribute('href', 'https://doi.org/10.1/abc');
    await user.upload(section.getByLabelText('Añadir PDF', { selector: 'input' }), new File(['%PDF-'], 'x.pdf', { type: 'application/pdf' }));
    expect(await section.findByRole('link', { name: 'Abrir PDF' })).toBeInTheDocument();
    expect(section.getByText(/caduca en 30 días/)).toBeInTheDocument();
    await user.click(section.getByRole('button', { name: 'Quitar PDF' }));
    expect(await section.findByText('Sin PDF.')).toBeInTheDocument();
    expect(changes().map((c) => c.method)).toEqual(['PUT', 'DELETE']);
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
    const code = within(inspector).getByRole('region', { name: 'BibTeX' });
    expect(code).toHaveTextContent('author = {Ann Smith},');
    await user.click(within(inspector).getByRole('button', { name: 'Corregir la referencia' }));
    await user.click(within(inspector).getByRole('radio', { name: 'BibTeX' }));
    const editor = EditorView.findFromDOM(await within(inspector).findByRole('textbox', { name: 'BibTeX' }))!;
    expect(editor.state.doc.toString()).toBe('@article{smith2020,\n  author = {Ann Smith},\n  title = {Title of smith2020},\n  year = {2020},\n}\n');
    expect(within(inspector).getByRole('button', { name: 'Guardar' })).toBeDisabled();

    const bibtex = '@article{smith2020b,\n  title = {Nuevo título},\n}\n';
    act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: bibtex } }));
    await user.click(within(inspector).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writes()).toContainEqual({ method: 'PUT', path: '/api/v1/library/references/r1', body: { bibtex } }));
    // The table follows the new key and the viewer shows the stored text.
    expect(await within(t).findByText('smith2020b')).toBeInTheDocument();
    expect(await within(inspector).findByRole('region', { name: 'BibTeX' })).toHaveTextContent('Nuevo título');
  });

  it('corrects a field in a form, leaving the rest of the entry as it was', async () => {
    const { writes } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(rowOf(t, 'smith2020')).getByText('Title of smith2020'));
    const inspector = await screen.findByRole('complementary', { name: 'Detalle de la referencia' });
    await user.click(within(inspector).getByRole('button', { name: 'Corregir la referencia' }));
    const year = within(inspector).getByRole('textbox', { name: 'year' });
    await user.clear(year);
    await user.type(within(inspector).getByRole('textbox', { name: 'journal' }), '{{');
    expect(within(inspector).getByRole('alert')).toHaveTextContent('llaves sin pareja');
    expect(within(inspector).getByRole('button', { name: 'Guardar' })).toBeDisabled();
    await user.clear(within(inspector).getByRole('textbox', { name: 'journal' }));
    await user.type(year, '2021{Enter}');
    const bibtex = '@article{smith2020,\n  author = {Ann Smith},\n  title = {Title of smith2020},\n  year = {2021},\n}\n';
    await waitFor(() => expect(writes()).toContainEqual({ method: 'PUT', path: '/api/v1/library/references/r1', body: { bibtex } }));
  });

  it('shows a Spanish message when the new key is taken, and keeps the draft', async () => {
    const { replies } = renderLibrary(SAMPLE());
    replies.put = () => problem(409, 'REFERENCE_CITEKEY_TAKEN', 'Citekey taken');
    const user = userEvent.setup();
    const t = await table();
    await user.click(within(rowOf(t, 'doe2019')).getByText('Métodos numéricos'));
    const inspector = await screen.findByRole('complementary', { name: 'Detalle de la referencia' });
    await user.click(within(inspector).getByRole('button', { name: 'Corregir la referencia' }));
    await user.click(within(inspector).getByRole('radio', { name: 'BibTeX' }));
    const editor = EditorView.findFromDOM(await within(inspector).findByRole('textbox', { name: 'BibTeX' }))!;
    act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: '@book{knuth1984, title={x}}' } }));
    await user.click(within(inspector).getByRole('button', { name: 'Guardar' }));
    expect(await within(inspector).findByRole('alert')).toHaveTextContent('Ya hay una referencia con esa clave en la biblioteca.');
    expect(editor.state.doc.toString()).toBe('@book{knuth1984, title={x}}');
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
  it('lists each pasted entry with what the import would do, applies the resolutions at once, then uses the result in a project', async () => {
    const { writes } = renderLibrary(SAMPLE());
    const user = userEvent.setup();
    await table();
    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar referencias' });
    expect(within(dialog).getByRole('textbox', { name: 'Enlace, DOI, BibTeX, RIS o CSL-JSON' })).toHaveFocus();
    // Nothing to import yet: no list, no button.
    expect(within(dialog).queryByRole('button', { name: 'Importar' })).not.toBeInTheDocument();

    await user.paste('@article{nuevo2024, title={Nuevo}}\n@article{smith2020, title={Igual}}\n@book{doe2019, title={Otro contenido}}\n');
    const rows = await within(dialog).findByRole('list', { name: 'Referencias encontradas' });
    await waitFor(() =>
      expect(within(rows).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        expect.stringMatching(/^Nueva: Nuevonuevo2024/),
        expect.stringMatching(/^En la biblioteca: Igualsmith2020/),
        expect.stringContaining('La clave doe2019 ya es de otro artículo.'),
      ]),
    );
    // "Already there" is an info icon; its message lives in the tooltip.
    expect(within(rows).getByRole('button', { name: 'smith2020 ya está en la biblioteca' })).toBeInTheDocument();
    // Conflicts are skipped unless resolved; the button names the action only.
    const resolution = within(rows).getByRole('radiogroup', { name: 'Qué hacer con «doe2019»' });
    expect(within(resolution).getByRole('radio', { name: 'Omitir' })).toBeChecked();
    const importButton = within(dialog).getByRole('button', { name: 'Importar' });
    expect(importButton).toBeEnabled();
    expect(importButton).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
    await user.click(within(resolution).getByRole('radio', { name: 'Reemplazar' }));
    await user.click(importButton);

    // The field becomes the project search; the outcome is announced, not printed.
    const search = await within(dialog).findByRole('combobox', { name: 'Usar en un proyecto' });
    expect(search).toHaveFocus();
    expect(within(dialog).getByRole('status')).toHaveTextContent('2 referencias importadas, 1 omitida.');
    const bib = '@article{nuevo2024, title={Nuevo}}\n\n@article{smith2020, title={Igual}}\n\n@book{doe2019, title={Otro contenido}}';
    expect(writes()).toEqual([
      { method: 'POST', path: '/api/v1/library/import/preview', body: { bibtex: bib } },
      { method: 'POST', path: '/api/v1/library/import', body: { bibtex: bib, resolutions: { doe2019: 'replace' } } },
    ]);

    // What the import left in the library (new, identical and replaced) goes to a project in one request.
    await user.click(within(dialog).getByRole('option', { name: /tesis-doctoral/ }));
    await waitFor(() => expect(within(dialog).getByRole('option', { name: /tesis-doctoral/ })).toHaveAttribute('aria-selected', 'true'));
    expect(writes().at(-1)).toEqual({ method: 'POST', path: '/api/v1/library/references/batch/usage', body: { referenceIds: ['r1', 'r2', 'r9'], projectId: 'p1', used: true } });
    expect(within(dialog).getByRole('status')).toHaveTextContent('2 referencias importadas, 1 omitida. En uso en tesis-doctoral.');

    await user.type(search, 'icassp');
    expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('articulo-icassp')]);
    await user.type(search, 'zzz');
    expect(within(dialog).getByText('Ningún proyecto se llama «icassplzzz».'.replace('pl', 'p'))).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Listo' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reads an uploaded .bib file into rows, and names a malformed entry by its line', async () => {
    const { replies } = renderLibrary(SAMPLE());
    replies.classify = true;
    const user = userEvent.setup();
    await table();
    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar referencias' });
    const file = new File(['﻿@misc{subido, title={Desde archivo}}\n\n@misc{roto, title = {x}\n'], 'refs.bib', { type: 'text/x-bibtex' });
    await user.upload(within(dialog).getByLabelText('Subir un archivo', { selector: 'input' }), file);
    const rows = await within(dialog).findByRole('list', { name: 'Referencias encontradas' });
    await waitFor(() =>
      expect(within(rows).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringMatching(/^Nueva: Desde archivosubido/), expect.stringContaining('BibTeX mal formadoLínea 4: no se importa.')]),
    );
    expect(within(dialog).getByRole('button', { name: 'Importar' })).toBeEnabled();
    await user.click(within(rows).getByRole('button', { name: 'Quitar subido' }));
    expect(await within(dialog).findByText('No hay nada nuevo que importar.')).toBeInTheDocument();
  });
});

const CROSSREF_BIBTEX = ' @inproceedings{He_2016, title={Deep Residual Learning for Image Recognition}, DOI={10.1109/cvpr.2016.90}, author={He, Kaiming and Zhang, Xiangyu}, year={2016}, month=June, pages={770–778} }';
const TIDY = '@inproceedings{he2016deep,\n  title = {Deep Residual Learning for Image Recognition},\n  doi = {10.1109/cvpr.2016.90},\n  author = {He, Kaiming and Zhang, Xiangyu},\n  year = {2016},\n  month = jun,\n  pages = {770--778},\n}\n';

describe('import from a link', () => {
  const open = async () => {
    const user = userEvent.setup();
    await table();
    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar referencias' });
    return { user, dialog, field: within(dialog).getByRole('textbox', { name: 'Enlace, DOI, BibTeX, RIS o CSL-JSON' }) };
  };
  const rowTexts = (dialog: HTMLElement) => within(within(dialog).getByRole('list', { name: 'Referencias encontradas' })).getAllByRole('listitem').map((li) => li.textContent);

  it('looks a pasted link up in the registry and lists its article, to import like any entry', async () => {
    const { replies, registry, writes, changes } = renderLibrary(SAMPLE());
    replies.classify = true;
    replies.registry = () => new Response(CROSSREF_BIBTEX, { headers: { 'content-type': 'application/x-bibtex' } });
    const { user, dialog, field } = await open();
    await user.paste('https://doi.org/10.1109/CVPR.2016.90');
    expect(field).toHaveValue('');
    await waitFor(() => expect(rowTexts(dialog)).toEqual([expect.stringMatching(/^Nueva: Deep Residual Learning for Image Recognitionhe2016deep · He, Zhang · 2016/)]));
    expect(registry).toEqual(['https://api.crossref.org/works/10.1109/CVPR.2016.90/transform/application/x-bibtex']);
    // Nothing reaches the library until the user imports: the lookup and the list only ask where the citation stands.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Importar' })).toBeEnabled());
    expect(writes()).toEqual([
      { method: 'POST', path: '/api/v1/library/import/preview', body: { bibtex: TIDY } },
      { method: 'POST', path: '/api/v1/library/import/preview', body: { bibtex: TIDY.trim() } },
    ]);
    expect(changes()).toEqual([]);
  });

  it('keeps one record per article: a new citation never takes the key of another', async () => {
    const { replies, changes } = renderLibrary([...SAMPLE(), reference('r7', 'he2016deep', { title: 'Deep learning for crops', doi: '10.9999/other' })]);
    replies.classify = true;
    replies.registry = () => new Response(CROSSREF_BIBTEX);
    const { user, dialog, field } = await open();
    await user.paste('10.1109/CVPR.2016.90');
    await waitFor(() => expect(rowTexts(dialog)).toEqual([expect.stringContaining('he2016deepb · He, Zhang · 2016')]));

    // The same article again keeps its key: the preview reports the repeat.
    await user.click(field);
    await user.paste('https://doi.org/10.1109/CVPR.2016.90');
    await waitFor(() => expect(rowTexts(dialog)).toEqual([expect.stringContaining('he2016deepb'), expect.stringContaining('he2016deepb')]));
    expect(changes()).toEqual([]);
  });

  it('names the article the library already has (same DOI) and imports nothing', async () => {
    const { replies } = renderLibrary([...SAMPLE(), reference('r7', 'resnet', { doi: '10.1109/cvpr.2016.90' })]);
    replies.classify = true;
    replies.registry = () => new Response(CROSSREF_BIBTEX);
    const { user, dialog } = await open();
    await user.paste('10.1109/CVPR.2016.90');
    expect(await within(dialog).findByRole('button', { name: 'resnet ya está en la biblioteca' })).toBeInTheDocument();
    expect(rowTexts(dialog)).toEqual([expect.stringMatching(/^En la biblioteca: Title of resnetresnet/)]);
    expect(within(dialog).getByText('No hay nada nuevo que importar.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Importar' })).toBeDisabled();
  });

  it('explains a link it cannot use and offers the bookmark', async () => {
    const { registry } = renderLibrary(SAMPLE());
    const { user, dialog, field } = await open();
    await user.type(field, 'https://ieeexplore.ieee.org/document/7780459{Enter}');
    await waitFor(() => expect(rowTexts(dialog)).toEqual([expect.stringContaining('IEEE Xplore no comparte la citaAbre el artículo y usa el marcador «Añadir a Pliego».')]));
    expect(registry).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Usar el marcador' }));
    const bookmark = within(dialog).getByText('Añadir a Pliego').closest('a')!;
    expect(bookmark.getAttribute('href')).toMatch(/^javascript:.*\/library\?add=/);
  });

  it('opens on the link of /library?add= (the bookmark) and clears it from the address when closed', async () => {
    const { replies, router } = renderLibrary(SAMPLE(), '/library?add=10.1109%2FCVPR.2016.90');
    replies.classify = true;
    replies.registry = () => new Response(CROSSREF_BIBTEX);
    const user = userEvent.setup();
    const dialog = await screen.findByRole('dialog', { name: 'Importar referencias' });
    await waitFor(() => expect(rowTexts(dialog)).toEqual([expect.stringContaining('Deep Residual Learning for Image Recognition')]));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.search).toEqual({});
  });
});
