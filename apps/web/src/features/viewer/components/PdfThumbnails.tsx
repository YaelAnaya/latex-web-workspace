import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { PageSize } from '../lib/layout';

/** Thumbnails are rasterised once at this CSS width and scaled by CSS, so resizing the strip never re-renders. */
const RENDER_WIDTH = 176;

export interface PdfThumbnailsProps {
  doc: PDFDocumentProxy;
  pageSizes: readonly PageSize[];
  /** 0-based current page. */
  currentIndex: number;
  onGoToPage: (index: number) => void;
}

/** Scrollable strip of page thumbnails; only those near the strip's viewport are rasterised. */
export function PdfThumbnails({ doc, pageSizes, currentIndex, onGoToPage }: PdfThumbnailsProps) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the current page visible in the strip (instant on mount, smooth afterwards).
  const first = useRef(true);
  useEffect(() => {
    const item = listRef.current?.querySelector('[aria-current="page"]');
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    item?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: first.current || reduced ? 'auto' : 'smooth' });
    first.current = false;
  }, [currentIndex]);

  return (
    <div ref={listRef} className="scroll-fade-y flex h-full flex-col items-center gap-3 overflow-x-hidden overflow-y-auto px-3 py-3">
      {Array.from({ length: doc.numPages }, (_, i) => {
        const current = i === currentIndex;
        const size = pageSizes[i] ?? pageSizes[0];
        return (
          <button
            key={i}
            type="button"
            aria-label={t('workspace.pdf.goToPage', { page: i + 1 })}
            aria-current={current ? 'page' : undefined}
            onClick={() => onGoToPage(i)}
            className={cn(
              'group flex w-full shrink-0 flex-col items-center gap-1 text-[11px] tabular-nums transition-transform duration-150 ease-out outline-none active:scale-[0.96]',
              current ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span
              className={cn(
                'relative block w-full bg-pdf-page outline-1 -outline-offset-1 outline-border transition-shadow duration-150 ease-out',
                current ? 'shadow-[0_0_0_2px_var(--color-primary)]' : 'group-hover:shadow-[0_0_0_2px_var(--color-border)]',
              )}
              style={{ aspectRatio: size && size.height > 0 ? size.width / size.height : 0.77 }}
            >
              <Thumb doc={doc} pageNumber={i + 1} scroller={listRef} />
            </span>
            {i + 1}
          </button>
        );
      })}
    </div>
  );
}

/** Observes the slot and rasterises the page only while it is within 240px of the strip's viewport. */
function Thumb({ doc, pageNumber, scroller }: { doc: PDFDocumentProxy; pageNumber: number; scroller: React.RefObject<HTMLElement | null> }) {
  const slot = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    const el = slot.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => entry && setNear(entry.isIntersecting), {
      root: scroller.current,
      rootMargin: '240px 0px',
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scroller]);

  return <span ref={slot} className="absolute inset-0">{near && <ThumbCanvas doc={doc} pageNumber={pageNumber} />}</span>;
}

function ThumbCanvas({ doc, pageNumber }: { doc: PDFDocumentProxy; pageNumber: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    let task: RenderTask | null = null;
    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: RENDER_WIDTH / base.width });
        const outputScale = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        task = page.render({ canvas, viewport, transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined });
        await task.promise;
      } catch (error) {
        if (!cancelled && (error as { name?: string }).name !== 'RenderingCancelledException') {
          console.warn(`PDF thumbnail ${pageNumber} failed to render`, error);
        }
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNumber]);

  return <canvas ref={canvasRef} aria-hidden className="block size-full" />;
}
