import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask, TextLayer } from 'pdfjs-dist';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncBox } from '@/lib/api-contract';
import { pdfBoxToCssRect, type PdfPagePoint } from '../lib/coordinates';
import { locateAnchor, type TextAnchor } from '../lib/text-anchor';
import { loadPdfJs } from '../lib/pdfjs';
import { inverseRequestFromClick, isInverseSyncClick } from '../lib/sync';

/** A passage of a page to highlight, found again by its text. */
export interface PdfMark extends TextAnchor {
  id: string;
  page: number;
  color: string;
}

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
  marks?: readonly PdfMark[];
  /** Whether the text of a mark is on this page. */
  onMarkLocated?: ((id: string, found: boolean) => void) | undefined;
}

const NO_MARKS: readonly PdfMark[] = [];

interface MarkBox {
  id: string;
  color: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The lines of a range, relative to its page. */
function boxesOf(range: Range, page: HTMLElement): Omit<MarkBox, 'id' | 'color'>[] {
  const origin = page.getBoundingClientRect();
  return Array.from(range.getClientRects?.() ?? [])
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height }));
}

function markSearchHits(container: HTMLElement, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  for (const span of container.querySelectorAll('span')) {
    const hit = needle.length > 0 && (span.textContent ?? '').toLocaleLowerCase().includes(needle);
    span.classList.toggle('pdf-search-hit', hit);
  }
}

/** One rendered page: canvas (DPR-aware), text layer and SyncTeX overlay. */
export function PdfPage({ doc, pageNumber, scale, width, height, searchQuery, boxes, highlightKey = 0, onPageSize, onViewport, onInverseSync, marks = NO_MARKS, onMarkLocated }: PdfPageProps) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  /** Counts the text layers drawn: the marks are placed over the current one. */
  const [textDrawn, setTextDrawn] = useState(0);
  const [markBoxes, setMarkBoxes] = useState<MarkBox[]>([]);
  const reportMark = useEffectEvent((id: string, found: boolean) => onMarkLocated?.(id, found));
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
        if (cancelled) return;
        markCurrentQuery(container);
        setTextDrawn((n) => n + 1);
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

  useLayoutEffect(() => {
    const container = textRef.current;
    if (!container || textDrawn === 0) return;
    const boxes: MarkBox[] = [];
    for (const mark of marks) {
      const found = locateAnchor(container, mark);
      reportMark(mark.id, found !== null);
      if (found) boxes.push(...boxesOf(found, container).map((box) => ({ ...box, id: mark.id, color: mark.color })));
    }
    setMarkBoxes(boxes);
  }, [marks, textDrawn]);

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
      aria-label={t('editor.pdf.pageLabel', { page: pageNumber })}
      data-page-number={pageNumber}
      onClick={onClick}
      className="relative mx-auto bg-pdf-page outline-1 outline-border"
      style={{ width, height, '--scale-factor': scale, '--total-scale-factor': scale } as React.CSSProperties}
    >
      <canvas ref={canvasRef} aria-hidden className="block" />
      {current && markBoxes.map(({ id, color, ...box }, i) => <div key={`${id}-${i}`} aria-hidden data-mark={id} data-color={color} className="pdf-mark" style={box} />)}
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
