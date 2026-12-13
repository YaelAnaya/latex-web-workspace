import { fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useLayoutStore } from '@/stores/layout-store';
import { createViewport } from '../lib/coordinates';
import type { PdfPagePoint } from '../lib/coordinates';

/* pdf.js is mocked: documents are fakes whose pages render nothing. */
interface FakeDoc {
  name: string;
  numPages: number;
  destroyed: boolean;
  getPage: (n: number) => Promise<unknown>;
  getTextContent?: never;
  destroy: () => Promise<void>;
}

function fakeDoc(name: string, numPages: number): FakeDoc {
  const doc: FakeDoc = {
    name,
    numPages,
    destroyed: false,
    getPage: async () => ({
      getViewport: ({ scale }: { scale: number }) => Object.assign(createViewport({ viewBox: [0, 0, 600, 800], scale, rotation: 0 }), { scale }),
      render: () => ({ promise: Promise.resolve(), cancel() {} }),
      streamTextContent: () => new ReadableStream(),
      getTextContent: async () => ({ items: [] }),
      cleanup() {},
    }),
    destroy: async () => {
      doc.destroyed = true;
    },
  };
  return doc;
}

const loadCandidatePdf = vi.fn<(source: { key: string; url: string }) => Promise<FakeDoc>>();

vi.mock('../lib/pdfjs', () => ({
  loadCandidatePdf: (source: { key: string; url: string }) => loadCandidatePdf(source),
  loadPdfJs: async () => ({
    TextLayer: class {
      render() {
        return Promise.resolve();
      }
      cancel() {}
    },
  }),
}));

const { PdfViewer } = await import('./PdfViewer');

const Providers = ({ children }: { children: React.ReactNode }) => <TooltipProvider>{children}</TooltipProvider>;
const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: Providers });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  loadCandidatePdf.mockReset();
  useLayoutStore.setState({ pdfThumbnails: false });
});

describe('PdfViewer candidate swap', () => {
  it('keeps the previous PDF visible when the new candidate fails, and offers a retry', async () => {
    const first = fakeDoc('A', 3);
    loadCandidatePdf.mockResolvedValueOnce(first);
    const { rerender } = render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} />);
    await waitFor(() => expect(screen.getByText('/ 3')).toBeInTheDocument());

    loadCandidatePdf.mockRejectedValueOnce(new Error('InvalidPDFException'));
    rerender(<PdfViewer source={{ key: 'b', url: '/b.pdf' }} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Se mantiene la última versión válida'));
    expect(screen.getByText('/ 3')).toBeInTheDocument();
    expect(first.destroyed).toBe(false);

    // Retry succeeds: the new document replaces the old one, which is destroyed.
    const second = fakeDoc('B', 2);
    loadCandidatePdf.mockResolvedValueOnce(second);
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByText('/ 2')).toBeInTheDocument());
    await waitFor(() => expect(first.destroyed).toBe(true));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lets the search field shrink in a narrow toolbar instead of overlapping the sync/download actions', async () => {
    // Regression (E2E): a fixed-width input inside a shrinking form painted over the forward-sync button.
    loadCandidatePdf.mockResolvedValueOnce(fakeDoc('A', 3));
    render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} />);
    await waitFor(() => expect(screen.getByText('/ 3')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /^Buscar en el PDF/ }));
    const search = screen.getByRole('searchbox');
    expect(search.className).toContain('min-w-0');
    expect(search.closest('label')?.className).toContain('min-w-0');
    expect(search.closest('form')?.className).toContain('shrink');
  });

  it('search expands from an icon button, Escape closes it', async () => {
    loadCandidatePdf.mockResolvedValueOnce(fakeDoc('A', 3));
    render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} />);
    await waitFor(() => expect(screen.getByText('/ 3')).toBeInTheDocument());
    expect(screen.queryByRole('searchbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Buscar en el PDF/ }));
    const search = screen.getByRole('searchbox');
    expect(search).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('keeps the toolbar on one 40px row', () => {
    render(<PdfViewer source={null} />);
    const toolbar = screen.getByRole('toolbar');
    expect(toolbar.className).toContain('h-10');
    expect(toolbar.className).toContain('overflow-hidden');
    expect(screen.getByText('/ –').className).toContain('whitespace-nowrap');
  });

  it('shows the custom empty state without a source', () => {
    render(<PdfViewer source={null} empty={<p>Sin PDF todavía</p>} />);
    expect(screen.getByText('Sin PDF todavía')).toBeInTheDocument();
  });

  it('Alt+click on a page sends the PDF point; a plain click does not', async () => {
    loadCandidatePdf.mockResolvedValueOnce(fakeDoc('A', 1));
    const onInverseSync = vi.fn<(point: PdfPagePoint) => void>();
    render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} onInverseSync={onInverseSync} />);
    const page = await screen.findByRole('group', { name: 'Página 1' });
    // Wait until the page has its viewport (rendered at the current scale), then Alt+click.
    await waitFor(() => {
      fireEvent.click(page, { altKey: true, clientX: 10, clientY: 10 });
      expect(onInverseSync).toHaveBeenCalled();
    });
    const callsWithAlt = onInverseSync.mock.calls.length;
    fireEvent.click(page, { clientX: 10, clientY: 10 });
    fireEvent.click(page, { metaKey: true, clientX: 10, clientY: 10 });
    expect(onInverseSync).toHaveBeenCalledTimes(callsWithAlt);
    expect(onInverseSync.mock.calls[0]![0].page).toBe(1);
  });

  describe('zoom and fit', () => {
    const percent = (n: number) => screen.getByRole('status', { name: `Zoom: ${n}%` });
    const loaded = async () => {
      loadCandidatePdf.mockResolvedValueOnce(fakeDoc('A', 3));
      render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} />);
      await waitFor(() => expect(screen.getByText('/ 3')).toBeInTheDocument());
    };

    it('the fit segmented control switches the mode (sticky fit vs. actual size)', async () => {
      await loaded();
      const group = screen.getByRole('radiogroup', { name: 'Ajuste' });
      const width = within(group).getByRole('radio', { name: 'Ajustar al ancho' });
      const page = within(group).getByRole('radio', { name: 'Página completa' });
      const actual = within(group).getByRole('radio', { name: 'Tamaño real (100 %)' });
      expect(width).toHaveAttribute('aria-checked', 'true');
      expect(width.className).toContain('bg-foreground');

      await userEvent.click(actual);
      expect(actual).toHaveAttribute('aria-checked', 'true');
      expect(width).toHaveAttribute('aria-checked', 'false');
      expect(percent(100)).toBeInTheDocument();

      await userEvent.click(page);
      expect(page).toHaveAttribute('aria-checked', 'true');
      expect(actual).toHaveAttribute('aria-checked', 'false');

      await userEvent.click(width);
      expect(width).toHaveAttribute('aria-checked', 'true');
    });

    it('− and + step through the presets and update the readout', async () => {
      await loaded();
      await userEvent.click(screen.getByRole('radio', { name: 'Tamaño real (100 %)' }));
      await userEvent.click(screen.getByRole('button', { name: /^Acercar/ }));
      expect(percent(125)).toHaveTextContent('125 %');
      await userEvent.click(screen.getByRole('button', { name: /^Alejar/ }));
      await userEvent.click(screen.getByRole('button', { name: /^Alejar/ }));
      expect(percent(75)).toBeInTheDocument();
      // Leaving a fit mode with − / + turns the zoom into a fixed one.
      expect(screen.getByRole('radio', { name: 'Ajustar al ancho' })).toHaveAttribute('aria-checked', 'false');
    });

    it('⌘/Ctrl + wheel (and pinch) zooms multiplicatively and cancels the browser zoom', async () => {
      await loaded();
      await userEvent.click(screen.getByRole('radio', { name: 'Tamaño real (100 %)' }));
      const scroller = screen.getByRole('group', { name: 'Página 1' }).closest<HTMLElement>('.overflow-auto')!;
      expect(fireEvent.wheel(scroller, { ctrlKey: true, deltaY: -100, clientX: 5, clientY: 5 })).toBe(false);
      await waitFor(() => expect(percent(111)).toBeInTheDocument()); // e^0.1
      // A plain wheel scrolls as usual.
      expect(fireEvent.wheel(scroller, { deltaY: -100 })).toBe(true);
      expect(percent(111)).toBeInTheDocument();
    });

    it('⌘/Ctrl + = − 0 act only while focus is in the pane', async () => {
      await loaded();
      await userEvent.click(screen.getByRole('radio', { name: 'Tamaño real (100 %)' }));
      const scroller = screen.getByRole('group', { name: 'Página 1' }).closest<HTMLElement>('.overflow-auto')!;
      (document.activeElement as HTMLElement).blur(); // focus outside the pane (e.g. the editor)
      fireEvent.keyDown(document.body, { key: '=', ctrlKey: true });
      expect(percent(100)).toBeInTheDocument();
      scroller.focus();
      expect(fireEvent.keyDown(scroller, { key: '=', ctrlKey: true })).toBe(false);
      expect(percent(125)).toBeInTheDocument();
      fireEvent.keyDown(scroller, { key: '-', ctrlKey: true });
      expect(percent(100)).toBeInTheDocument();
      fireEvent.keyDown(scroller, { key: '0', ctrlKey: true });
      expect(screen.getByRole('radio', { name: 'Ajustar al ancho' })).toHaveAttribute('aria-checked', 'true');
    });
  });

  describe('thumbnails', () => {
    it('the header toggle shows and hides the strip (persisted in the layout store); a click navigates', async () => {
      loadCandidatePdf.mockResolvedValueOnce(fakeDoc('A', 3));
      render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} />);
      await waitFor(() => expect(screen.getByText('/ 3')).toBeInTheDocument());
      const toggle = screen.getByRole('button', { name: 'Miniaturas' });
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByRole('button', { name: 'Ir a la página 1' })).toBeNull();

      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(useLayoutStore.getState().pdfThumbnails).toBe(true);
      expect(screen.getByRole('button', { name: 'Ir a la página 1' })).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('separator', { name: 'Ancho de las miniaturas' })).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Ir a la página 3' }));
      expect(screen.getByRole('textbox', { name: /^Ir a la página/ })).toHaveValue('3');
      expect(screen.getByRole('button', { name: 'Ir a la página 3' })).toHaveAttribute('aria-current', 'page');

      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(useLayoutStore.getState().pdfThumbnails).toBe(false);
      expect(screen.queryByRole('separator', { name: 'Ancho de las miniaturas' })).toBeNull();
      // The strip is inert while it animates closed, then unmounted.
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Ir a la página 3' })).toBeNull());
    });
  });

  describe('context menu', () => {
    it('opens on the pages with the zoom, thumbnails and search actions; Copy text and Go to source are disabled without selection/handler', async () => {
      loadCandidatePdf.mockResolvedValueOnce(fakeDoc('A', 1));
      render(<PdfViewer source={{ key: 'a', url: '/a.pdf' }} downloadUrl="/a.pdf?download=1" />);
      const page = await screen.findByRole('group', { name: 'Página 1' });
      fireEvent.contextMenu(page);
      expect(await screen.findByRole('menuitem', { name: /Acercar/ })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Copiar texto/ })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('menuitem', { name: /Ir al código fuente/ })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('menuitem', { name: /Mostrar miniaturas/ })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Descargar PDF/ })).not.toHaveAttribute('aria-disabled');

      await userEvent.click(screen.getByRole('menuitem', { name: /Buscar en el PDF/ }));
      expect(await screen.findByRole('searchbox')).toBeInTheDocument();
    });
  });
});
