import { EditorView } from '@codemirror/view';
import { QueryClient, QueryClientProvider, queryOptions } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { EditorSession } from '@/features/editor/lib/editor-session';
import { createEditorExtensions } from '@/features/editor/lib/extensions';
import { nullLspAdapter } from '@/features/editor/lib/lsp-adapter';
import { ISSUE_KIND, recordsFromParse, type ServerIndex } from '../lib/merge';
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

const documents: Record<string, string> = { 'refs.bib': REFS, 'main.tex': MAIN, 'extra.bib': '@misc{extra1, title={Extra}}\n' };

const serverIndex = (): ServerIndex => ({
  entries: [...recordsFromParse('refs.bib', parseBibtex(REFS)), ...recordsFromParse('extra.bib', parseBibtex(documents['extra.bib']!))].map((r) => ({ ...r, live: false })),
  warnings: [{ kind: ISSUE_KIND.MALFORMED, message: 'x', reason: 'expected-comma', path: 'extra.bib', range: { start: 0, end: 1 }, line: 1, key: null }],
  files: ['extra.bib', 'refs.bib'],
});

vi.mock('../api', () => ({
  useBibliography: () => ({ data: serverIndex(), isPending: false, error: null, refetch: vi.fn() }),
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
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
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

  it('inserts a citation at the cursor of the active .tex buffer with the suggested command first', async () => {
    session.open({ path: 'main.tex', text: MAIN, diskHash: 'm'.repeat(64) });
    const at = MAIN.indexOf('Hello');
    act(() => view.dispatch({ selection: { anchor: at + 5 } }));
    const panel = renderPanel();
    const user = userEvent.setup();
    await user.click(panel.getByRole('button', { name: 'Insertar cita de knuth1984' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['\\citepsugerido', '\\citetsugerido', '\\citesugerido', '\\parencite', '\\autocite']);
    await user.click(items[0]!);
    expect(session.getText('main.tex')).toBe(MAIN.slice(0, at + 5) + '\\citep{knuth1984}' + MAIN.slice(at + 5));
    expect(transactions).toBe(1);
  });

  it('disables citation insertion when the active buffer is not LaTeX', () => {
    session.open({ path: 'refs.bib', text: REFS, diskHash: 'r'.repeat(64) });
    const panel = renderPanel();
    expect(panel.getByRole('button', { name: 'Insertar cita de knuth1984' })).toBeDisabled();
    expect(panel.getByText(/Abre un archivo \.tex/)).toBeInTheDocument();
  });

  it('opens an entry in the editor and selects its range', async () => {
    const panel = renderPanel();
    const user = userEvent.setup();
    const list = panel.getByRole('list', { name: 'Entradas de la bibliografía' });
    await user.click(within(list).getByText('doe2020'));
    await waitFor(() => expect(session.getActivePath()).toBe('refs.bib'));
    const { from, to } = view.state.selection.main;
    expect(view.state.doc.sliceString(from, to)).toMatch(/^@article\{doe2020,[\s\S]*\}$/);
  });
});
