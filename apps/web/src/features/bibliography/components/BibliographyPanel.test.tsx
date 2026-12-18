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

  it('adds an entry as ONE localized transaction at the end of the .bib buffer, opening it first', async () => {
    const panel = renderPanel();
    expect(session.has('refs.bib')).toBe(false);
    const user = userEvent.setup();
    await user.click(panel.getByRole('button', { name: 'Nueva entrada' }));
    const dialog = screen.getByRole('dialog', { name: 'Nueva entrada' });
    await user.selectOptions(within(dialog).getByLabelText('Archivo .bib'), 'refs.bib');

    await user.type(within(dialog).getByLabelText(/^Clave/), 'Doe2020');
    expect(within(dialog).getByText('Ya existe una entrada con esta clave.')).toBeInTheDocument(); // case-insensitive
    await user.clear(within(dialog).getByLabelText(/^Clave/));
    await user.type(within(dialog).getByLabelText(/^Clave/), 'newkey');
    await user.type(within(dialog).getByLabelText(/^Autores/), 'R&D Team');
    await user.type(within(dialog).getByLabelText(/^Título/), '100% of R_0');
    await user.click(within(dialog).getByRole('button', { name: 'Añadir entrada' }));
    // Required journal/year are missing: nothing was inserted.
    expect(within(dialog).getAllByText('Este campo es obligatorio.')).toHaveLength(2);
    expect(session.has('refs.bib')).toBe(false);

    await user.type(within(dialog).getByLabelText(/^Revista/), 'Journal of Tests');
    await user.type(within(dialog).getByLabelText(/^Año/), '2024');
    await user.click(within(dialog).getByRole('button', { name: 'Añadir entrada' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(session.getActivePath()).toBe('refs.bib');
    const text = session.getText('refs.bib')!;
    expect(text.startsWith(REFS)).toBe(true); // everything that was there is untouched
    expect(text.slice(REFS.length)).toBe(
      '\n@article{newkey,\n  author  = {R\\&D Team},\n  title   = {100\\% of R\\_0},\n  journal = {Journal of Tests},\n  year    = {2024},\n}\n',
    );
    expect(transactions).toBe(1);
    expect(session.isDirty('refs.bib')).toBe(true);
    // The live buffer now contributes the entry to the list.
    await waitFor(() => expect(panel.getByText('newkey')).toBeInTheDocument());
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
        expect(panel.getByText('Sin entradas')).toBeInTheDocument();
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
        calls: [],
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: Request) => {
          const url = new URL(input.url);
          const text = input.method === 'GET' || input.method === 'DELETE' ? '' : await input.text();
          const body = text ? (JSON.parse(text) as unknown) : null;
          fake.calls.push({ method: input.method, path: `${url.pathname}${url.search}`, body });
          const p = url.pathname;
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
  });
});
