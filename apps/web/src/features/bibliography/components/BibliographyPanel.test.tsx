import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { ApiError } from '@latexws/api-client';
import { QueryClient, QueryClientProvider, queryOptions } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { EditorSession } from '@/features/editor/lib/editor-session';
import { createEditorExtensions } from '@/features/editor/lib/extensions';
import { nullLspAdapter } from '@/features/editor/lib/lsp-adapter';
import { BIB_SOURCE, ISSUE_KIND, recordsFromParse, type ServerIndex } from '../lib/merge';
import { parseBibtex } from '../lib/parser';
import { BibliographyPanel } from './BibliographyPanel';

// jsdom has no layout: CodeMirror measures text through Range rects.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

// Radix menus need ResizeObserver and pointer-capture APIs that jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => undefined;
Element.prototype.scrollIntoView ??= () => undefined;

const REFS = `% Fixture bibliography: keep comments and unknown fields intact.
@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The {\\TeX}book},
  year      = {1984},
  x-custom  = {unknown field preserved},
}

@article{doe2020,
  author  = {Jane Doe and Juan Pérez},
  title   = {Métodos de prueba},
  journal = {Journal of Fixtures},
  year    = {2020},
}
`;
const MAIN = '\\documentclass{article}\n\\usepackage[numbers]{natbib}\n\\begin{document}\nHello world.\n\\end{document}\n';
/** Cites doe2020 twice (one inside a multi-key command) and knuth1984 never; `extra1` once. */
const CITING =
  '\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nAs shown by \\citep{doe2020}, and \\citet[p.~2]{extra1,doe2020}.\n% \\cite{knuth1984}\n\\end{document}\n';

/** A biblatex root that does not load pliego.bib yet. */
const THESIS = '\\documentclass{article}\n\\usepackage{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\nx\n\\end{document}\n';

const documents: Record<string, string> = { 'refs.bib': REFS, 'main.tex': MAIN, 'extra.bib': '@misc{extra1, title={Extra}}\n', 'thesis.tex': THESIS };

const serverIndex = (): ServerIndex => ({
  entries: [...recordsFromParse('refs.bib', parseBibtex(REFS)), ...recordsFromParse('extra.bib', parseBibtex(documents['extra.bib']!))].map((r) => ({ ...r, live: false })),
  warnings: [{ kind: ISSUE_KIND.MALFORMED, message: 'x', reason: 'expected-comma', path: 'extra.bib', range: { start: 0, end: 1 }, line: 1, key: null }],
  files: ['extra.bib', 'refs.bib'],
});

const bibState = vi.hoisted(() => ({ override: null as ServerIndex | null, result: {} as Record<string, unknown>, refetch: vi.fn() }));

vi.mock('../api', () => ({
  useBibliography: () => ({ data: bibState.override ?? serverIndex(), isPending: false, isFetching: false, error: null, refetch: bibState.refetch, ...bibState.result }),
}));

// The panel is rendered without a router: its links to the library page become plain anchors.
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

vi.mock('@/features/editor/api', () => ({
  documentQueryOptions: (_projectId: string, path: string) =>
    queryOptions({ queryKey: ['doc', path], queryFn: () => Promise.resolve({ path, text: documents[path] ?? '', diskHash: 'h'.repeat(64), eol: 'LF', bom: false }) }),
}));

function makeSession() {
  const commands = { save: vi.fn(), saveAll: vi.fn(), build: vi.fn(), forwardSync: vi.fn(), insertEquation: vi.fn(), insertTable: vi.fn() };
  return new EditorSession((path, languageId) =>
    createEditorExtensions({ path, languageId, label: path, commands, lsp: { adapter: () => nullLspAdapter, documentRef: () => null } }),
  );
}

describe('BibliographyPanel', () => {
  let session: EditorSession;
  let view: EditorView;
  let host: HTMLElement;
  let transactions: number;

  beforeEach(() => {
    transactions = 0;
    host = document.createElement('div');
    document.body.appendChild(host);
    session = makeSession();
    view = new EditorView({
      parent: host,
      dispatchTransactions: (trs) => {
        for (const tr of trs) {
          if (tr.docChanged) transactions += 1;
          session.applyTransaction(tr);
        }
      },
    });
    session.attachView(view);
  });

  afterEach(() => {
    bibState.result = {};
    bibState.refetch.mockReset();
    session.detachView();
    view.destroy();
    host.remove();
  });

  function renderPanel() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EditorSessionContext value={session}>
            <BibliographyPanel projectId="p1" />
          </EditorSessionContext>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    // The CodeMirror host shares document.body: scope queries to the panel.
    return within(container);
  }

  it('lists and searches entries by key, author, title and year', async () => {
    const panel = renderPanel();
    const list = panel.getByRole('list', { name: 'Entradas de la bibliografía' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3); // group headers are not list items
    const knuth = within(list).getByText('knuth1984').closest('li')!;
    expect(knuth).toHaveTextContent('[3]'); // sorted by key: doe2020, extra1, knuth1984
    expect(knuth).toHaveTextContent('Donald E. Knuth (1984).');
    expect(within(knuth).getByText('The TeXbook', { selector: 'i' })).toBeInTheDocument();
    const doe = within(list).getByText('doe2020').closest('li')!;
    expect(doe).toHaveTextContent('Jane Doe & Juan Pérez (2020). Métodos de prueba. Journal of Fixtures.');
    const user = userEvent.setup();
    const search = panel.getByRole('searchbox', { name: 'Buscar referencias' });
    await user.type(search, 'pérez 2020');
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('doe2020')).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'nada-coincide');
    expect(panel.getByText('Sin resultados')).toBeInTheDocument();
  });

  it('shows warnings and merges the live parse of a dirty .bib buffer', async () => {
    session.open({ path: 'extra.bib', text: documents['extra.bib']!, diskHash: 'x'.repeat(64) });
    const panel = renderPanel();
    expect(panel.getByRole('button', { name: /1 aviso/ })).toBeInTheDocument();
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: '@misc{live1, title={Not saved yet}}\n' } }));
    await waitFor(() => expect(panel.getByText('live1')).toBeInTheDocument());
    expect(panel.getAllByText('sin guardar')).toHaveLength(2); // every entry of a dirty buffer is live
    // The buffer parse replaces the server warning for extra.bib (the buffer is well-formed).
    await waitFor(() => expect(panel.queryByRole('button', { name: /aviso/ })).not.toBeInTheDocument());
  });

  it('inserts citep / citet from the hover actions at the cursor of the active .tex buffer', async () => {
    session.open({ path: 'main.tex', text: MAIN, diskHash: 'm'.repeat(64) });
    const at = MAIN.indexOf('Hello');
    act(() => view.dispatch({ selection: { anchor: at + 5 } }));
    const panel = renderPanel();
    const user = userEvent.setup();
    const knuth = within(panel.getByText('knuth1984').closest('li')!);
    await user.click(knuth.getByRole('button', { name: 'Insertar \\citep{knuth1984}' }));
    expect(session.getText('main.tex')).toBe(MAIN.slice(0, at + 5) + '\\citep{knuth1984}' + MAIN.slice(at + 5));
    expect(transactions).toBe(1);
    expect(panel.getByRole('status')).toHaveTextContent('Insertado \\citep{knuth1984}');
    await user.click(knuth.getByRole('button', { name: 'Insertar \\citet{knuth1984}' }));
    expect(session.getText('main.tex')).toContain('\\citep{knuth1984}\\citet{knuth1984}');
    expect(transactions).toBe(2);
  });

  it('inserts the default cite command when the row itself is clicked', async () => {
    session.open({ path: 'main.tex', text: MAIN, diskHash: 'm'.repeat(64) });
    const at = MAIN.indexOf('Hello');
    act(() => view.dispatch({ selection: { anchor: at } }));
    const panel = renderPanel();
    await userEvent.setup().click(within(panel.getByText('doe2020').closest('li')!).getAllByRole('button')[0]!);
    expect(session.getText('main.tex')).toBe(MAIN.slice(0, at) + '\\cite{doe2020}' + MAIN.slice(at));
  });

  it('offers the biblatex pair instead when biblatex is loaded', () => {
    const biblatex = '\\documentclass{article}\n\\usepackage{biblatex}\n\\begin{document}\nx\n\\end{document}\n';
    session.open({ path: 'main.tex', text: biblatex, diskHash: 'b'.repeat(64) });
    const panel = renderPanel();
    const knuth = within(panel.getByText('knuth1984').closest('li')!);
    expect(knuth.getByRole('button', { name: 'Insertar \\autocite{knuth1984}' })).toBeInTheDocument();
    expect(knuth.getByRole('button', { name: 'Insertar \\parencite{knuth1984}' })).toBeInTheDocument();
    expect(knuth.queryByRole('button', { name: 'Insertar \\citep{knuth1984}' })).not.toBeInTheDocument();
  });

  it('disables the hover actions when the active buffer is not LaTeX and reports it on a row click', async () => {
    session.open({ path: 'refs.bib', text: REFS, diskHash: 'r'.repeat(64) });
    const panel = renderPanel();
    const knuth = within(panel.getByText('knuth1984').closest('li')!);
    expect(knuth.getByRole('button', { name: 'Insertar \\citep{knuth1984}' })).toBeDisabled();
    expect(knuth.getByRole('button', { name: 'Insertar \\citet{knuth1984}' })).toBeDisabled();
    expect(panel.getByText(/Abre un archivo \.tex/)).toBeInTheDocument();
    await userEvent.setup().click(knuth.getAllByRole('button')[0]!);
    expect(panel.getByRole('status')).toHaveTextContent('Activa un archivo .tex');
  });

  it('opens an entry in the editor and selects its range', async () => {
    const panel = renderPanel();
    const user = userEvent.setup();
    const list = panel.getByRole('list', { name: 'Entradas de la bibliografía' });
    await user.click(within(within(list).getByText('doe2020').closest('li')!).getByRole('button', { name: 'Abrir en el editor' }));
    await waitFor(() => expect(session.getActivePath()).toBe('refs.bib'));
    const { from, to } = view.state.selection.main;
    expect(view.state.doc.sliceString(from, to)).toMatch(/^@article\{doe2020,[\s\S]*\}$/);
  });

  describe('groups and usage in the active document', () => {
    // Group headers are aria-hidden (a list may only own list items): find them by their marker.
    const headings = (panel: ReturnType<typeof renderPanel>) => Array.from(panel.getByRole('list', { name: 'Entradas de la bibliografía' }).querySelectorAll('[data-kind="header"]'), (h) => h.textContent);

    it('without a LaTeX document everything is in "Resto" and nothing is in use', () => {
      const panel = renderPanel();
      expect(headings(panel)).toEqual(['Resto3']);
      expect(panel.queryByText(/\d×/)).not.toBeInTheDocument();
    });

    it('puts the keys cited in the active document under "En este archivo" with their usage count', () => {
      session.open({ path: 'cited.tex', text: CITING, diskHash: 'c'.repeat(64) });
      const panel = renderPanel();
      expect(headings(panel)).toEqual(['En este archivo2', 'Resto1']);
      const list = panel.getByRole('list', { name: 'Entradas de la bibliografía' });
      const order = within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent);
      expect(order).toHaveLength(3);
      expect(order[0]).toContain('[1]');
      expect(order[0]).toContain('doe2020');
      expect(order[0]).toContain('2×'); // \citep{doe2020} and \citet[..]{extra1,doe2020}
      expect(order[1]).toContain('extra1');
      expect(order[1]).toContain('1×');
      expect(order[2]).toContain('[3]');
      expect(order[2]).toContain('knuth1984'); // only cited in a comment
      expect(order[2]).not.toMatch(/\d×/);
    });

    it('filters by usage: "En uso" and "Sin usar", combined with the search', async () => {
      session.open({ path: 'cited.tex', text: CITING, diskHash: 'c'.repeat(64) });
      const panel = renderPanel();
      const user = userEvent.setup();
      const group = panel.getByRole('radiogroup', { name: 'Filtrar referencias' });
      expect(within(group).getByRole('radio', { name: 'Todas' })).toBeChecked();

      await user.click(within(group).getByRole('radio', { name: 'En uso' }));
      expect(within(group).getByRole('radio', { name: 'En uso' })).toBeChecked();
      expect(headings(panel)).toEqual(['En este archivo2']);
      expect(panel.getAllByRole('listitem')).toHaveLength(2);
      expect(panel.queryByText('knuth1984')).not.toBeInTheDocument();

      await user.click(within(group).getByRole('radio', { name: 'Sin usar' }));
      expect(headings(panel)).toEqual(['Resto1']);
      expect(panel.getByText('knuth1984')).toBeInTheDocument();
      expect(panel.queryByText('doe2020')).not.toBeInTheDocument();

      await user.type(panel.getByRole('searchbox', { name: 'Buscar referencias' }), 'doe');
      expect(panel.getByText('Sin resultados')).toBeInTheDocument();
      await user.click(within(group).getByRole('radio', { name: 'En uso' }));
      expect(panel.getAllByRole('listitem')).toHaveLength(1);
      expect(panel.getByText('doe2020')).toBeInTheDocument();
    });

    it('follows the active document as it is edited', () => {
      session.open({ path: 'cited.tex', text: CITING, diskHash: 'c'.repeat(64) });
      const panel = renderPanel();
      expect(headings(panel)).toEqual(['En este archivo2', 'Resto1']);
      act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: '\\autocite{knuth1984}\n' } }));
      expect(headings(panel)).toEqual(['En este archivo3']);
    });
  });

  describe('states', () => {
    it('shows an inline error whose Retry refetches, and no list when nothing is cached', async () => {
      bibState.result = { data: undefined, error: new ApiError({ code: 'X', status: 500, detail: 'boom', requestId: null, retryable: false }) };
      const panel = renderPanel();
      const alert = panel.getByRole('alert');
      expect(within(alert).getByText('No se pudo cargar la bibliografía.')).toBeInTheDocument();
      expect(panel.queryByRole('list', { name: 'Entradas de la bibliografía' })).not.toBeInTheDocument();
      await userEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
      expect(bibState.refetch).toHaveBeenCalledTimes(1);
    });

    it('keeps the cached entries below the inline error when a refresh fails', () => {
      bibState.result = { error: new Error('offline') };
      const panel = renderPanel();
      expect(panel.getByRole('alert')).toBeInTheDocument();
      expect(panel.getByRole('list', { name: 'Entradas de la bibliografía' })).toBeInTheDocument();
    });

    it('disables Retry while the refetch is in flight', () => {
      bibState.result = { data: undefined, error: new Error('offline'), isFetching: true };
      const panel = renderPanel();
      expect(within(panel.getByRole('alert')).getByRole('button', { name: 'Reintentando…' })).toBeDisabled();
    });

    it('shows the illustrated empty state with a working "Añadir entrada" action', async () => {
      bibState.override = { entries: [], warnings: [], files: ['refs.bib'] };
      try {
        const panel = renderPanel();
        // No entries of its own: the panel opens on the library, where references live.
        expect(panel.getByRole('tab', { name: /Biblioteca/ })).toHaveAttribute('aria-selected', 'true');
        await userEvent.click(panel.getByRole('tab', { name: /Proyecto/ }));
        expect(panel.getByText('Sin entradas propias')).toBeInTheDocument();
        await userEvent.click(panel.getByRole('button', { name: 'Añadir entrada' }));
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
      } finally {
        bibState.override = null;
      }
    });

    it('shows a skeleton (after 150 ms) instead of "Cargando…" while the first load runs', () => {
      vi.useFakeTimers();
      try {
        bibState.result = { data: undefined, isPending: true };
        const panel = renderPanel();
        const status = panel.getByRole('status', { name: 'Cargando…' });
        expect(status).toBeEmptyDOMElement();
        act(() => void vi.advanceTimersByTime(200));
        expect(status).not.toBeEmptyDOMElement();
        expect(panel.queryByText('Cargando…')).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('virtualized list (thousands of entries)', () => {
    const TOTAL = 5000;
    /** Estimated height of an entry (jsdom measures 0, so the estimate stands) and of a group header. */
    const ROW = 72;
    const HEADER = 28;
    const EXTENT = HEADER + TOTAL * ROW;

    beforeEach(() => {
      const text = Array.from({ length: TOTAL }, (_, i) => `@article{key${i}, author={Author ${i}}, title={Title ${i}}, year={2000}}`).join('\n');
      bibState.override = {
        entries: recordsFromParse('big.bib', parseBibtex(text)).map((r) => ({ ...r, live: false })),
        warnings: [],
        files: ['big.bib'],
      };
      // jsdom has no layout: give the scroll area a 600px viewport over the full virtual extent.
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => EXTENT });
      // ... and emulate scrolling for the virtualizer (`scrollTo` sets scrollTop and fires `scroll`).
      Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
        this.scrollTop = typeof options === 'number' ? options : (options?.top ?? 0);
        this.dispatchEvent(new Event('scroll'));
      } as typeof Element.prototype.scrollTo;
    });

    afterEach(() => {
      bibState.override = null;
      delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
      delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
      delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
    });

    const rows = (panel: ReturnType<typeof renderPanel>) => within(panel.getByRole('list', { name: 'Entradas de la bibliografía' })).getAllByRole('listitem');

    it('renders 5,000 entries with only a window of rows in the DOM, and exposes the full set size', () => {
      const panel = renderPanel();
      expect(panel.getByText('5000 entradas')).toBeInTheDocument();
      expect(panel.getByRole('list', { name: 'Entradas de la bibliografía' }).querySelector('[data-kind="header"]')).toHaveTextContent('Resto5000');
      const list = panel.getByRole('list', { name: 'Entradas de la bibliografía' });
      expect(list).toHaveStyle({ height: `${EXTENT}px` });
      const items = rows(panel);
      expect(items.length).toBeGreaterThan(5);
      expect(items.length).toBeLessThan(60);
      expect(items[0]).toHaveAttribute('aria-posinset', '1');
      expect(items.every((li) => li.getAttribute('aria-setsize') === String(TOTAL))).toBe(true);
      expect(items.map((li) => Number(li.getAttribute('aria-posinset')))).toEqual(items.map((_, i) => i + 1)); // contiguous window
      expect(panel.getByText('key0')).toBeInTheDocument();
      expect(panel.queryByText('key4999')).not.toBeInTheDocument();
      expect(panel.queryByRole('button', { name: /Mostrar más/ })).not.toBeInTheDocument();
    });

    const posinsets = (panel: ReturnType<typeof renderPanel>) => rows(panel).map((li) => Number(li.getAttribute('aria-posinset')));
    const scrollTo = (panel: ReturnType<typeof renderPanel>, row: number) => {
      const scroller = panel.getByRole('list', { name: 'Entradas de la bibliografía' }).parentElement!;
      act(() => {
        scroller.scrollTop = HEADER + ROW * row;
        scroller.dispatchEvent(new Event('scroll'));
      });
    };
    const focusedPos = () => document.activeElement?.closest('li')?.getAttribute('aria-posinset');
    const firstOpen = (panel: ReturnType<typeof renderPanel>) => within(rows(panel)[0]!).getAllByRole('button')[0]!;

    it('renders the window that matches the scroll position', () => {
      const panel = renderPanel();
      scrollTo(panel, 2500);
      const items = posinsets(panel);
      expect(items.length).toBeLessThan(60);
      expect(items).toContain(2501);
      // The tab-stop row (first) stays mounted; everything else is the scrolled window.
      expect(items.filter((n) => n < 2400)).toEqual([1]);
      // The group header stays mounted (pinned) while its entries scroll.
      expect(panel.getByRole('list', { name: 'Entradas de la bibliografía' }).querySelector('[data-kind="header"]')).toHaveStyle({ position: 'sticky', top: '0px' });
    });

    it('filtering updates the set size and returns to the top', async () => {
      const panel = renderPanel();
      const user = userEvent.setup();
      scrollTo(panel, 2500);
      await user.type(panel.getByRole('searchbox', { name: 'Buscar referencias' }), 'key49');
      const expected = 1 + 10 + 100; // key49, key490..key499, key4900..key4999
      await waitFor(() => expect(rows(panel)[0]).toHaveAttribute('aria-setsize', String(expected)));
      expect(rows(panel).length).toBeLessThan(expected); // still windowed
      expect(posinsets(panel)[0]).toBe(1);
    });

    it('keeps a single tab stop (roving tabindex) and moves focus with the arrow, Page, Home and End keys', async () => {
      const panel = renderPanel();
      const user = userEvent.setup();
      const tabStops = () => within(panel.getByRole('list', { name: 'Entradas de la bibliografía' })).getAllByRole('button', { hidden: true }).filter((b) => b.tabIndex === 0);
      // The row button and its hover actions (\citep, \citet, open) are all in the first row.
      expect(new Set(tabStops().map((b) => b.closest('li')!.getAttribute('aria-posinset')))).toEqual(new Set(['1']));

      act(() => firstOpen(panel).focus()); // (a click would also move focus into the editor)
      await user.keyboard('{ArrowDown}');
      await waitFor(() => expect(focusedPos()).toBe('2'));
      expect(new Set(tabStops().map((b) => b.closest('li')!.getAttribute('aria-posinset')))).toEqual(new Set(['2']));
      await user.keyboard('{ArrowUp}');
      await waitFor(() => expect(focusedPos()).toBe('1'));
      await user.keyboard('{ArrowUp}'); // clamped at the first row
      expect(focusedPos()).toBe('1');

      await user.keyboard('{PageDown}');
      await waitFor(() => expect(focusedPos()).toBe('8')); // 600px viewport / 72px = 8 rows per page, minus one
      await user.keyboard('{End}');
      await waitFor(() => expect(focusedPos()).toBe(String(TOTAL)));
      await waitFor(() => expect(posinsets(panel)).not.toContain(1)); // the window followed the focus to the end
      expect(rows(panel).length).toBeLessThan(60);
      await user.keyboard('{Home}');
      await waitFor(() => expect(focusedPos()).toBe('1'));
      await waitFor(() => expect(posinsets(panel)).not.toContain(TOTAL));
    });

    it('keeps the focused row mounted (the tab stop never disappears) when scrolling away from it', async () => {
      const panel = renderPanel();
      act(() => firstOpen(panel).focus());
      scrollTo(panel, 3000);
      expect(posinsets(panel)).toContain(3001);
      expect(posinsets(panel)).toContain(1);
      expect(firstOpen(panel).tabIndex).toBe(0);
    });
  });

  describe('Project and Library sections (ADR-0007 phase 3)', () => {
    const NOW = '2026-12-12T10:00:00Z';
    const LIB_ENTRY = '@article{lib2021,\n  author = {Ada Lovelace},\n  title = {Notas},\n  year = {2021},\n}\n';
    const libRef = (id: string, citekey: string, over: Record<string, unknown> = {}) => ({
      id,
      citekey,
      entryType: 'article',
      fields: [],
      doi: null,
      author: 'Ada Lovelace',
      title: `Notas ${citekey}`,
      year: '2021',
      projectCount: 1,
      projects: [{ id: 'p1', displayName: 'tesis' }],
      createdAt: NOW,
      updatedAt: NOW,
      ...over,
    });
    type Status = { path: string; state: string; stale: boolean; referenceCount: number; loaded: boolean; rootTex: string | null };
    let fake: {
      used: ReturnType<typeof libRef>[];
      library: ReturnType<typeof libRef>[];
      file: Status;
      create: (bibtex: string) => Response;
      /** The import preview of one entry (where a looked-up citation stands). */
      classify: () => Record<string, unknown>;
      /** The DOI registries (ADR-0009): never the app's own API. */
      registry: (url: URL) => Response;
      asked: string[];
      /** Keys the library holds with the very content the project has (after an import, or from the start). */
      identical: Set<string>;
      /** Preview and import whole payloads like the server (the move), instead of `classify`. */
      importer: boolean;
      usage: () => Response | null;
      calls: { method: string; path: string; body: unknown }[];
    };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const problem = (status: number, code: string) =>
      new Response(JSON.stringify({ title: code, status, detail: code, code, requestId: null, retryable: false, existingId: 'x' }), { status, headers: { 'content-type': 'application/problem+json' } });
    const writes = () => fake.calls.filter((c) => c.method !== 'GET');

    beforeEach(() => {
      fake = {
        used: [libRef('r1', 'lib2021'), libRef('r2', 'doe2020', { author: 'Jane Doe', title: 'Biblioteca' })],
        library: [libRef('r1', 'lib2021'), libRef('r3', 'turing1950', { author: 'Alan Turing', title: 'Computing Machinery', year: '1950', projectCount: 0 })],
        file: { path: 'pliego.bib', state: 'synced', stale: false, referenceCount: 2, loaded: true, rootTex: 'main.tex' },
        create: () => json(libRef('r9', 'knuth1984'), 201),
        classify: () => ({ status: 'new', existingId: null, reason: null }),
        registry: () => new Response('Resource not found.', { status: 404 }),
        asked: [],
        identical: new Set(),
        importer: false,
        usage: () => null,
        calls: [],
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: Request) => {
          const url = new URL(typeof input === 'string' ? input : input.url);
          if (url.hostname !== 'localhost') {
            fake.asked.push(url.href);
            return fake.registry(url);
          }
          const text = input.method === 'GET' || input.method === 'DELETE' ? '' : await input.text();
          const body = text ? (JSON.parse(text) as unknown) : null;
          fake.calls.push({ method: input.method, path: `${url.pathname}${url.search}`, body });
          const p = url.pathname;
          if (fake.importer && (p === '/api/v1/library/import/preview' || p === '/api/v1/library/import')) {
            const { bibtex, resolutions = {} } = body as { bibtex: string; resolutions?: Record<string, string> };
            const known = () => [...fake.library, ...fake.used];
            const items = parseBibtex(bibtex).entries.map((entry) => {
              const existing = known().find((r) => r.citekey.toLowerCase() === entry.key.toLowerCase());
              const item = { citekey: entry.key, entryType: entry.type.toLowerCase(), title: null };
              if (!existing) return { ...item, status: 'new', existingId: null, reason: null };
              return fake.identical.has(existing.citekey) ? { ...item, status: 'identical', existingId: existing.id, reason: null } : { ...item, status: 'conflict', existingId: existing.id, reason: 'citekey' };
            });
            if (p.endsWith('/preview')) return json({ items, warnings: [] });
            let created = 0;
            let replaced = 0;
            for (const item of items) {
              if (item.status === 'new') {
                fake.library.push(libRef(`m-${item.citekey}`, item.citekey, { projectCount: 0 }));
                created += 1;
              } else if (item.status === 'conflict' && resolutions[item.citekey] === 'replace') replaced += 1;
              else continue;
              fake.identical.add(item.citekey);
            }
            return json({ created, replaced, skipped: items.length - created - replaced });
          }
          if (p === '/api/v1/library/references/batch/usage') {
            const refused = fake.usage();
            if (refused) return refused;
            const ids = (body as { referenceIds: string[] }).referenceIds;
            const refs = fake.library.filter((r) => ids.includes(r.id));
            fake.used.push(...refs.filter((r) => !fake.used.includes(r)));
            return json({ items: refs });
          }
          if (p === '/api/v1/library/import/preview') return json({ items: [{ citekey: 'x', entryType: 'article', title: null, ...fake.classify() }], warnings: [] });
          const one = /^\/api\/v1\/library\/references\/(\w+)$/.exec(p);
          if (one && input.method === 'GET') return json({ ...fake.library.find((r) => r.id === one[1])!, projects: [] });
          if (p === '/api/v1/projects/p1/references' && input.method === 'GET') return json({ items: fake.used, total: fake.used.length, nextCursor: null });
          if (p === '/api/v1/projects/p1/library-file') return json(fake.file);
          if (p === '/api/v1/projects/p1/library-file/restore') return json({ ...fake.file, state: 'synced' });
          if (p === '/api/v1/projects/p1/library-file/adopt-edits') return json({ created: ['nuevo'], updated: ['lib2021'], unchanged: 0, removed: [], file: { ...fake.file, state: 'synced' } });
          const usage = /^\/api\/v1\/projects\/p1\/references\/(\w+)$/.exec(p);
          if (usage) {
            const ref = fake.library.find((r) => r.id === usage[1]) ?? fake.used.find((r) => r.id === usage[1])!;
            if (input.method === 'PUT' && !fake.used.includes(ref)) fake.used.push(ref);
            if (input.method === 'DELETE') fake.used = fake.used.filter((r) => r.id !== ref.id);
            return json(ref);
          }
          if (p === '/api/v1/library/references' && input.method === 'GET') return json({ items: fake.library, total: fake.library.length, nextCursor: null });
          if (p === '/api/v1/library/references' && input.method === 'POST') return fake.create((body as { bibtex: string }).bibtex);
          return json({});
        }),
      );
      // pliego.bib (library) next to the project's .bib files; doe2020 is in both → a library conflict.
      const index = serverIndex();
      bibState.override = {
        ...index,
        entries: [...index.entries, ...recordsFromParse('pliego.bib', parseBibtex(LIB_ENTRY + '@article{doe2020, title={Biblioteca}}\n'), BIB_SOURCE.LIBRARY).map((r) => ({ ...r, live: false }))],
        libraryFiles: ['pliego.bib'],
      };
    });

    afterEach(() => {
      bibState.override = null;
      vi.unstubAllGlobals();
    });

    const openLibrary = async (panel: ReturnType<typeof renderPanel>) => {
      await userEvent.setup().click(panel.getByRole('tab', { name: /Biblioteca/ }));
      return panel.findByRole('list', { name: 'Referencias de la biblioteca en este proyecto' });
    };

    it('Proyecto lists only the project .bib entries; a key also in pliego.bib is a library conflict, not a duplicate', async () => {
      const panel = renderPanel();
      expect(panel.getByRole('tab', { name: /Proyecto/ })).toHaveAttribute('aria-selected', 'true');
      expect(panel.getByRole('tab', { name: /Proyecto/ })).toHaveTextContent('3');
      await waitFor(() => expect(panel.getByRole('tab', { name: /Biblioteca/ })).toHaveTextContent('2'));
      const list = panel.getByRole('list', { name: 'Entradas de la bibliografía' });
      expect(within(list).queryByText('lib2021')).not.toBeInTheDocument(); // pliego.bib stays out of the project list
      expect(within(within(list).getByText('doe2020').closest('li')!).getByText('También en pliego.bib')).toBeInTheDocument();
      await userEvent.setup().click(panel.getByRole('button', { name: /2 avisos/ }));
      expect(panel.getByText('La clave «doe2020» también está en pliego.bib (biblioteca): BibTeX verá dos definiciones.')).toBeInTheDocument();
      expect(panel.queryByText(/Clave duplicada/)).not.toBeInTheDocument();
    });

    it('Biblioteca lists the references in use: click cites, × removes from the project, conflicts are marked', async () => {
      session.open({ path: 'main.tex', text: MAIN, diskHash: 'm'.repeat(64) });
      const at = MAIN.indexOf('Hello');
      act(() => view.dispatch({ selection: { anchor: at } }));
      const panel = renderPanel();
      const list = await openLibrary(panel);
      const doe = within(list).getByText('doe2020').closest('li')!;
      expect(within(doe).getByText('También en refs.bib')).toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(within(within(list).getByText('lib2021').closest('li')!).getAllByRole('button')[0]!);
      expect(session.getText('main.tex')).toBe(MAIN.slice(0, at) + '\\cite{lib2021}' + MAIN.slice(at));
      await user.click(within(doe).getByRole('button', { name: 'Quitar doe2020 del proyecto' }));
      await waitFor(() => expect(writes()).toContainEqual({ method: 'DELETE', path: '/api/v1/projects/p1/references/r2', body: null }));
      expect(await panel.findByText('«doe2020» quitada del proyecto.')).toBeInTheDocument();
      await waitFor(() => expect(within(list).queryByText('doe2020')).not.toBeInTheDocument());
    });

    it('adds from the library: search, add and cite links the reference to the project first', async () => {
      session.open({ path: 'main.tex', text: MAIN, diskHash: 'm'.repeat(64) });
      act(() => view.dispatch({ selection: { anchor: MAIN.indexOf('Hello') } }));
      const panel = renderPanel();
      await openLibrary(panel);
      const user = userEvent.setup();
      await user.click(panel.getByRole('button', { name: 'Añadir de la biblioteca' }));
      const results = await panel.findByRole('list', { name: 'Resultados de la biblioteca' });
      expect(within(within(results).getByText('lib2021').closest('li')!).getByText('En el proyecto')).toBeInTheDocument();
      await user.click(within(results).getByRole('button', { name: 'Añadir turing1950 y citarla' }));
      await waitFor(() => expect(writes()).toContainEqual({ method: 'PUT', path: '/api/v1/projects/p1/references/r3', body: null }));
      await waitFor(() => expect(session.getText('main.tex')).toContain('\\cite{turing1950}Hello'));
      expect(panel.getByRole('status')).toHaveTextContent('Insertado \\cite{turing1950}; «turing1950» añadida al proyecto.');
    });

    it('pliego.bib edited on disk: move the edits to the library, or restore after confirming', async () => {
      fake.file = { ...fake.file, state: 'modified' };
      const panel = renderPanel();
      await openLibrary(panel);
      const user = userEvent.setup();
      const notice = await panel.findByRole('region', { name: 'Estado de pliego.bib' });
      expect(notice).toHaveTextContent('pliego.bib se modificó fuera de Pliego');
      await user.click(within(notice).getByRole('button', { name: 'Pasar ediciones a la biblioteca' }));
      await waitFor(() => expect(writes()).toContainEqual({ method: 'POST', path: '/api/v1/projects/p1/library-file/adopt-edits', body: null }));
      expect(await panel.findByText('Ediciones pasadas a la biblioteca: 1 nuevas, 1 actualizadas, 0 quitadas.')).toBeInTheDocument();

      fake.file = { ...fake.file, state: 'modified' };
      await user.click(panel.getByRole('button', { name: 'Actualizar' }));
      const restore = await within(await panel.findByRole('region', { name: 'Estado de pliego.bib' })).findByRole('button', { name: 'Restaurar' });
      await user.click(restore);
      const dialog = await screen.findByRole('alertdialog', { name: '¿Restaurar pliego.bib?' });
      await user.click(within(dialog).getByRole('button', { name: 'Restaurar' }));
      await waitFor(() => expect(writes()).toContainEqual({ method: 'POST', path: '/api/v1/projects/p1/library-file/restore', body: null }));
    });

    it('missing / stale / unavailable states explain themselves', async () => {
      fake.file = { ...fake.file, state: 'missing' };
      const panel = renderPanel();
      await openLibrary(panel);
      const region = await panel.findByRole('region', { name: 'Estado de pliego.bib' });
      expect(region).toHaveTextContent('pliego.bib no está en el proyecto');
      expect(within(region).getByRole('button', { name: 'Regenerar' })).toBeInTheDocument();
    });

    it('offers to load pliego.bib from the root .tex as ONE undoable edit of the buffer (not a disk write)', async () => {
      fake.file = { ...fake.file, loaded: false, rootTex: 'thesis.tex' };
      const panel = renderPanel();
      await openLibrary(panel);
      const region = await panel.findByRole('region', { name: 'Estado de pliego.bib' });
      expect(region).toHaveTextContent('thesis.tex no carga pliego.bib');
      const user = userEvent.setup();
      await user.click(await within(region).findByRole('button', { name: 'Añadir \\addbibresource{pliego.bib}' }));
      await waitFor(() => expect(session.getActivePath()).toBe('thesis.tex'));
      expect(session.getText('thesis.tex')).toBe(THESIS.replace('\\addbibresource{refs.bib}\n', '\\addbibresource{refs.bib}\n\\addbibresource{pliego.bib}\n'));
      expect(transactions).toBe(1);
      expect(session.isDirty('thesis.tex')).toBe(true);
      expect(writes()).toEqual([]);
      expect(panel.getByRole('status')).toHaveTextContent('Añadido \\addbibresource{pliego.bib} a thesis.tex');
      // The offer turns into "save to apply" while the buffer is unsaved.
      expect(await panel.findByText('thesis.tex ya carga pliego.bib; guarda el archivo para aplicarlo.')).toBeInTheDocument();
      act(() => void undo(view));
      expect(session.getText('thesis.tex')).toBe(THESIS);
    });

    it('"Añadir a la biblioteca" sends the entry\'s BibTeX; a taken key is reported', async () => {
      const panel = renderPanel();
      const user = userEvent.setup();
      const knuth = within(panel.getByText('knuth1984').closest('li')!);
      await user.click(knuth.getByRole('button', { name: 'Añadir a la biblioteca' }));
      const entry = REFS.slice(REFS.indexOf('@book{knuth1984'), REFS.indexOf('}\n\n@article') + 1);
      await waitFor(() => expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/library/references', body: { bibtex: entry } }]));
      expect(await panel.findByText('«knuth1984» añadida a la biblioteca.')).toBeInTheDocument();

      fake.create = () => problem(409, 'REFERENCE_CITEKEY_TAKEN');
      await user.click(knuth.getByRole('button', { name: 'Añadir a la biblioteca' }));
      expect(await panel.findByText('«knuth1984» ya está en la biblioteca.')).toBeInTheDocument();
    });

    describe('the library is where references are written (ADR-0010)', () => {
      const fill = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, key: string) => {
        await user.clear(within(dialog).getByLabelText(/^Clave/));
        await user.type(within(dialog).getByLabelText(/^Clave/), key);
      };

      it('"Nueva entrada" registers the entry in the library and uses it in the project; no .bib file is touched', async () => {
        fake.create = () => {
          const created = libRef('r9', 'newkey', { projectCount: 0 });
          fake.library.push(created);
          return json(created, 201);
        };
        const panel = renderPanel();
        const user = userEvent.setup();
        await user.click(panel.getByRole('button', { name: 'Nueva entrada' }));
        const dialog = screen.getByRole('dialog', { name: 'Nueva entrada' });
        expect(within(dialog).queryByLabelText('Archivo .bib')).not.toBeInTheDocument();

        await fill(user, dialog, 'Doe2020');
        expect(within(dialog).getByText('Ya existe una entrada con esta clave.')).toBeInTheDocument(); // the project has it (case-insensitive)
        await fill(user, dialog, 'newkey');
        await user.type(within(dialog).getByLabelText(/^Autores/), 'R&D Team');
        await user.type(within(dialog).getByLabelText(/^Título/), '100% of R_0');
        await user.click(within(dialog).getByRole('button', { name: 'Añadir entrada' }));
        // Required journal/year are missing: nothing was sent.
        expect(within(dialog).getAllByText('Este campo es obligatorio.')).toHaveLength(2);
        expect(writes()).toEqual([]);

        await user.type(within(dialog).getByLabelText(/^Revista/), 'Journal of Tests');
        await user.type(within(dialog).getByLabelText(/^Año/), '2024');
        await user.click(within(dialog).getByRole('button', { name: 'Añadir entrada' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(writes()).toEqual([
          { method: 'POST', path: '/api/v1/library/references', body: { bibtex: '@article{newkey,\n  author  = {R\\&D Team},\n  title   = {100\\% of R\\_0},\n  journal = {Journal of Tests},\n  year    = {2024},\n}' } },
          { method: 'PUT', path: '/api/v1/projects/p1/references/r9', body: null },
        ]);
        // Pliego writes nothing to the project's own .bib files.
        expect(session.has('refs.bib')).toBe(false);
        expect(transactions).toBe(0);
        expect(panel.getByRole('tab', { name: /Biblioteca/ })).toHaveAttribute('aria-selected', 'true');
        expect(panel.getByRole('status')).toHaveTextContent('«newkey» añadida a la biblioteca y al proyecto.');
      });

      it('"Nueva entrada" reports a key the library already has, and keeps the form', async () => {
        fake.create = () => problem(409, 'REFERENCE_CITEKEY_TAKEN');
        const panel = renderPanel();
        const user = userEvent.setup();
        await user.click(panel.getByRole('button', { name: 'Nueva entrada' }));
        const dialog = screen.getByRole('dialog', { name: 'Nueva entrada' });
        await fill(user, dialog, 'taken2024');
        await user.type(within(dialog).getByLabelText(/^Autores/), 'A');
        await user.type(within(dialog).getByLabelText(/^Título/), 'T');
        await user.type(within(dialog).getByLabelText(/^Revista/), 'J');
        await user.type(within(dialog).getByLabelText(/^Año/), '2024');
        await user.click(within(dialog).getByRole('button', { name: 'Añadir entrada' }));
        expect(await within(dialog).findByText('Ya existe una entrada con esta clave.')).toBeInTheDocument();
        expect(writes().map((c) => c.path)).toEqual(['/api/v1/library/references']);
        // Another key clears the error.
        await fill(user, dialog, 'free2024');
        expect(within(dialog).queryByText('Ya existe una entrada con esta clave.')).not.toBeInTheDocument();
      });

      const KNUTH = REFS.slice(REFS.indexOf('@book{knuth1984'), REFS.indexOf('}\n\n@article') + 1);
      const DOE = REFS.slice(REFS.indexOf('@article{doe2020')).trimEnd();
      const PAYLOAD = `@misc{extra1, title={Extra}}\n\n${KNUTH}\n\n${DOE}\n`;

      const openMove = async (panel: ReturnType<typeof renderPanel>) => {
        const user = userEvent.setup();
        expect(panel.getByText('3 entradas están en archivos .bib del proyecto, fuera de la biblioteca.')).toBeInTheDocument();
        await user.click(panel.getByRole('button', { name: 'Pasar a la biblioteca' }));
        const dialog = await screen.findByRole('dialog', { name: 'Pasar las referencias del proyecto a la biblioteca' });
        await within(dialog).findByRole('list', { name: 'Entradas del archivo' });
        return { user, dialog };
      };

      it('"Pasar a la biblioteca" imports the project entries, uses them, takes them out of the .bib buffers and loads pliego.bib', async () => {
        fake.importer = true;
        fake.file = { ...fake.file, rootTex: 'thesis.tex' };
        const panel = renderPanel();
        const { user, dialog } = await openMove(panel);
        // doe2020 is a different reference in the library: skipped by default, so it stays in refs.bib.
        expect(within(dialog).getByText('2 nuevas')).toBeInTheDocument();
        expect(within(dialog).getByText('1 en conflicto')).toBeInTheDocument();
        expect(within(dialog).getByRole('radiogroup', { name: 'Qué hacer con «doe2020»' })).toBeInTheDocument();
        // Reviewing changes nothing.
        expect(writes()).toEqual([{ method: 'POST', path: '/api/v1/library/import/preview', body: { bibtex: PAYLOAD } }]);
        expect(session.has('refs.bib')).toBe(false);

        await user.click(within(dialog).getByRole('button', { name: 'Pasar 2 referencias' }));
        const done = await screen.findByRole('dialog', { name: 'Referencias pasadas' });
        expect(done).toHaveTextContent('2 referencias ya están en la biblioteca y en uso en este proyecto. 1 entrada se queda en los archivos .bib del proyecto.');
        expect(done).toHaveTextContent('Guarda extra.bib, refs.bib, thesis.tex para aplicar el cambio; ⌘Z lo deshace en cada archivo.');
        // The library first, then the project's usage: one import, one usage request.
        const preview = { method: 'POST', path: '/api/v1/library/import/preview', body: { bibtex: PAYLOAD } };
        expect(writes().slice(1)).toEqual([
          preview,
          { method: 'POST', path: '/api/v1/library/import', body: { bibtex: PAYLOAD, resolutions: { doe2020: 'skip' } } },
          preview,
          { method: 'POST', path: '/api/v1/library/references/batch/usage', body: { referenceIds: ['m-extra1', 'm-knuth1984'], projectId: 'p1', used: true } },
        ]);
        // The buffers: the moved entries are gone, the comment and the entry that stays are intact, all unsaved.
        expect(session.getText('refs.bib')).toBe(`% Fixture bibliography: keep comments and unknown fields intact.\n${DOE}\n`);
        expect(session.getText('extra.bib')).toBe('');
        expect(session.getText('thesis.tex')).toBe(THESIS.replace('\\addbibresource{refs.bib}', '\\addbibresource{refs.bib}\n\\addbibresource{pliego.bib}'));
        expect(['refs.bib', 'extra.bib', 'thesis.tex'].map((path) => session.isDirty(path))).toEqual([true, true, true]);
        // Each edit is one undoable transaction.
        expect(transactions).toBe(3);
        act(() => void undo(view));
        expect(session.getText('thesis.tex')).toBe(THESIS);

        await user.click(within(done).getByRole('button', { name: 'Cerrar' }));
        expect(panel.getByRole('tab', { name: /Biblioteca/ })).toHaveAttribute('aria-selected', 'true');
      });

      it('"Pasar a la biblioteca" touches no file when the project cannot use the references, and says where things stand', async () => {
        fake.importer = true;
        fake.usage = () => problem(409, 'PROJECT_TRASHED');
        const panel = renderPanel();
        const { user, dialog } = await openMove(panel);
        await user.click(within(dialog).getByRole('button', { name: 'Pasar 2 referencias' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Las referencias están en la biblioteca, pero no se pudieron usar en el proyecto');
        expect(session.has('refs.bib')).toBe(false);
        expect(transactions).toBe(0);
        // Trying again finishes the move: the library already has them, so nothing is imported twice.
        fake.usage = () => null;
        await user.click(within(dialog).getByRole('button', { name: 'Pasar 2 referencias' }));
        await screen.findByRole('dialog', { name: 'Referencias pasadas' });
        expect(writes().filter((c) => c.path === '/api/v1/library/import')).toHaveLength(1);
        expect(session.getText('extra.bib')).toBe('');
      });
    });

    describe('a link in "add from the library" (ADR-0009)', () => {
      const CROSSREF = ' @inproceedings{He_2016, title={Deep Residual Learning for Image Recognition}, DOI={10.1109/cvpr.2016.90}, author={He, Kaiming and Zhang, Xiangyu}, year={2016} }';
      const TIDY = '@inproceedings{he2016deep,\n  title = {Deep Residual Learning for Image Recognition},\n  doi = {10.1109/cvpr.2016.90},\n  author = {He, Kaiming and Zhang, Xiangyu},\n  year = {2016},\n}\n';
      const LONG = { timeout: 4000 };

      const pasteLink = async (panel: ReturnType<typeof renderPanel>, link: string) => {
        await openLibrary(panel);
        const user = userEvent.setup();
        await user.click(panel.getByRole('button', { name: 'Añadir de la biblioteca' }));
        await user.click(panel.getByRole('searchbox', { name: 'Buscar en la biblioteca' }));
        await user.paste(link);
        return user;
      };

      it('registers a new article in the library on its way to the project, then cites it', async () => {
        session.open({ path: 'main.tex', text: MAIN, diskHash: 'm'.repeat(64) });
        act(() => view.dispatch({ selection: { anchor: MAIN.indexOf('Hello') } }));
        fake.registry = () => new Response(CROSSREF);
        fake.create = () => {
          const created = libRef('r9', 'he2016deep', { projectCount: 0 });
          fake.library.push(created);
          return json(created, 201);
        };
        const panel = renderPanel();
        const user = await pasteLink(panel, 'https://doi.org/10.1109/CVPR.2016.90');
        const result = await panel.findByRole('list', { name: 'Cita del enlace' }, LONG);
        expect(result).toHaveTextContent('Aún no está en la biblioteca');
        expect(result).toHaveTextContent('Deep Residual Learning for Image Recognition');
        expect(fake.asked).toEqual(['https://api.crossref.org/works/10.1109/CVPR.2016.90/transform/application/x-bibtex']);
        // Looking it up writes nothing: the row is the review.
        expect(writes().filter((c) => c.path !== '/api/v1/library/import/preview')).toEqual([]);

        await user.click(within(result).getByRole('button', { name: 'Añadir he2016deep a la biblioteca y citarla' }));
        await waitFor(() => expect(session.getText('main.tex')).toContain('\\cite{he2016deep}Hello'));
        expect(writes().filter((c) => c.path !== '/api/v1/library/import/preview')).toEqual([
          { method: 'POST', path: '/api/v1/library/references', body: { bibtex: TIDY } },
          { method: 'PUT', path: '/api/v1/projects/p1/references/r9', body: null },
        ]);
        expect(panel.getByRole('status')).toHaveTextContent('Insertado \\cite{he2016deep}; «he2016deep» añadida a la biblioteca y al proyecto.');
      });

      it('offers the reference the library already has for that article instead of a second record', async () => {
        fake.registry = () => new Response(CROSSREF);
        fake.classify = () => ({ status: 'conflict', existingId: 'r3', reason: 'doi' });
        const panel = renderPanel();
        const user = await pasteLink(panel, '10.1109/CVPR.2016.90');
        const result = await panel.findByRole('list', { name: 'Cita del enlace' }, LONG);
        expect(result).toHaveTextContent('Ya está en la biblioteca');
        expect(result).toHaveTextContent('turing1950');
        await user.click(within(result).getByRole('button', { name: 'Añadir turing1950 al proyecto' }));
        await waitFor(() => expect(writes()).toContainEqual({ method: 'PUT', path: '/api/v1/projects/p1/references/r3', body: null }));
        expect(writes().some((c) => c.path === '/api/v1/library/references')).toBe(false);
        expect(await panel.findByText('«turing1950» añadida al proyecto.')).toBeInTheDocument();
      });

      it('explains a link it cannot use without asking any registry', async () => {
        const panel = renderPanel();
        await pasteLink(panel, 'https://ieeexplore.ieee.org/document/7780459');
        const alert = await panel.findByRole('alert', {}, LONG);
        expect(alert).toHaveTextContent('Los enlaces de IEEE Xplore no incluyen el DOI.');
        expect(within(alert).getByRole('link', { name: 'Abrir la biblioteca' })).toHaveAttribute('href', '/library');
        expect(fake.asked).toEqual([]);
      });
    });
  });
});
