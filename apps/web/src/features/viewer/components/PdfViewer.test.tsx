import { fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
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

beforeEach(() => loadCandidatePdf.mockReset());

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

  it('lets the search field shrink in a narrow toolbar instead of overlapping the sync/download actions', () => {
    // Regression (E2E): a fixed-width input inside a shrinking form painted over the forward-sync button.
    render(<PdfViewer source={null} />);
    const search = screen.getByRole('searchbox');
    expect(search.className).toContain('min-w-0');
    expect(search.closest('label')?.className).toContain('min-w-0');
    expect(search.closest('form')?.className).toContain('shrink');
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
});
