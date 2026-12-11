import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask, TextLayer } from 'pdfjs-dist';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncBox } from '@/lib/api-contract';
import { pdfBoxToCssRect, type PdfPagePoint } from '../lib/coordinates';
import { loadPdfJs } from '../lib/pdfjs';
import { inverseRequestFromClick, isInverseSyncClick } from '../lib/sync';

export interface PdfPageProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  width: number;
  height: number;
  searchQuery: string;
  boxes: readonly SyncBox[];
  /** Changes on every forward sync so the fade animation restarts. */
  highlightKey?: number;
  /** Reports the real (unscaled) page size once known. */
  onPageSize: (pageNumber: number, width: number, height: number) => void;
  onViewport: (pageNumber: number, viewport: PageViewport | null) => void;
  onInverseSync?: ((point: PdfPagePoint) => void) | undefined;
}

function markSearchHits(container: HTMLElement, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  for (const span of container.querySelectorAll('span')) {
    const hit = needle.length > 0 && (span.textContent ?? '').toLocaleLowerCase().includes(needle);
    span.classList.toggle('pdf-search-hit', hit);
  }
}

/** One rendered page: canvas (DPR-aware), text layer and SyncTeX overlay. */
export function PdfPage({ doc, pageNumber, scale, width, height, searchQuery, boxes, highlightKey = 0, onPageSize, onViewport, onInverseSync }: PdfPageProps) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const markCurrentQuery = useEffectEvent((container: HTMLElement) => markSearchHits(container, searchQuery));
  const reportSize = useEffectEvent(onPageSize);
  const reportViewport = useEffectEvent(onViewport);

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    let page: PDFPageProxy | null = null;

    void (async () => {
      try {
        const pdfjs = await loadPdfJs();
        page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        reportSize(pageNumber, base.width, base.height);
        const viewport = page.getViewport({ scale });
        setViewport(viewport);
        reportViewport(pageNumber, viewport);

        const canvas = canvasRef.current;
        if (!canvas) return;
        const outputScale = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        renderTask = page.render({
          canvas,
          viewport,
          transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;

        const container = textRef.current;
        if (!container) return;
        container.replaceChildren();
        textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container, viewport });
        await textLayer.render();
        if (!cancelled) markCurrentQuery(container);
      } catch (error) {
        if (!cancelled && (error as { name?: string }).name !== 'RenderingCancelledException') {
          console.warn(`PDF page ${pageNumber} failed to render`, error);
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
      reportViewport(pageNumber, null);
      page?.cleanup();
    };
  }, [doc, pageNumber, scale]);

  useEffect(() => {
    if (textRef.current) markSearchHits(textRef.current, searchQuery);
  }, [searchQuery]);

  // Boxes/clicks are only meaningful for the viewport at the current scale.
  const current = viewport && Math.abs(viewport.scale - scale) < 1e-6 ? viewport : null;

  // Inverse SyncTeX is Alt+click (UX brief §5). The point is relative to this page's CSS rect.
  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!onInverseSync || !current || !isInverseSyncClick(event)) return;
    event.preventDefault();
    const { page, x, y } = inverseRequestFromClick(current, event.currentTarget.getBoundingClientRect(), pageNumber, event.clientX, event.clientY);
    onInverseSync({ page, x, y });
  };

  return (
    <div
      role="group"
      aria-label={t('workspace.pdf.pageLabel', { page: pageNumber })}
      data-page-number={pageNumber}
      onClick={onClick}
      className="relative mx-auto bg-pdf-page outline-1 outline-border"
      style={{ width, height, '--scale-factor': scale, '--total-scale-factor': scale } as React.CSSProperties}
    >
      <canvas ref={canvasRef} aria-hidden className="block" />
      <div ref={textRef} className="pdf-text-layer" />
      {current &&
        boxes.map((box, i) => {
          const r = pdfBoxToCssRect(current, box);
          return (
            <div key={`${highlightKey}-${i}`} className="pdf-sync-box" style={{ left: r.left, top: r.top, width: r.width, height: r.height }} />
          );
        })}
    </div>
  );
}
