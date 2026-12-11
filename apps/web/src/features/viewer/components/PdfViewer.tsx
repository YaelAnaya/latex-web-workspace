import type { PDFDocumentProxy, PageViewport } from 'pdfjs-dist';
import { AlertTriangleIcon, FileIcon } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import type { SyncBox } from '@/lib/api-contract';
import { useElementSize } from '@/lib/use-element-size';
import { pdfBoxToCssRect, type PdfPagePoint } from '../lib/coordinates';
import {
  anchorToScrollTop,
  captureAnchor,
  clampPageIndex,
  computeLayout,
  FIT,
  pageIndexAt,
  resolveScale,
  visibleRange,
  type PageSize,
  type ScrollAnchor,
  type ZoomSetting,
} from '../lib/layout';
import { beginCandidate, candidateAborted, candidateFailed, candidateLoaded, initialSwapState, needsLoad, type SwapState } from '../lib/pdf-swap';
import { loadCandidatePdf, type PdfSource } from '../lib/pdfjs';
import { PdfPage } from './PdfPage';
import { PdfToolbar } from './PdfToolbar';
import './pdf-viewer.css';

export interface PdfViewerHandle {
  /** Forward SyncTeX: scroll so the first box is visible. */
  revealBox(box: SyncBox): Promise<void>;
  goToPage(pageNumber: number): void;
}

export interface PdfViewerProps {
  source: PdfSource | null;
  /** PDF does not include recent changes (manifest ≠ saved state or dirty buffers). */
  stale?: boolean;
  downloadUrl?: string | undefined;
  highlights?: readonly SyncBox[];
  /** Changes on every forward sync so the highlight animation restarts. */
  highlightKey?: number;
  /** Alt+click (and the keyboard action) → PDF point for inverse SyncTeX. */
  onInverseSync?: ((point: PdfPagePoint) => void) | undefined;
  /** Toolbar action: editor cursor → PDF. */
  onForwardSync?: (() => void) | undefined;
  /** "Build" action next to the stale badge. */
  onBuild?: (() => void) | undefined;
  /** Notices under the toolbar (build failed, SyncTeX issues). */
  banner?: React.ReactNode;
  /** Replaces the default "no PDF yet" empty state. */
  empty?: React.ReactNode;
  ref?: React.Ref<PdfViewerHandle>;
}

const EMPTY_BOXES: readonly SyncBox[] = [];

export function PdfViewer({
  source,
  stale = false,
  downloadUrl,
  highlights = EMPTY_BOXES,
  highlightKey = 0,
  onInverseSync,
  onForwardSync,
  onBuild,
  banner,
  empty,
  ref,
}: PdfViewerProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(scrollRef);

  // `swapRef` is the source of truth for the async loader; `swap` mirrors it for rendering.
  const swapRef = useRef<SwapState<PDFDocumentProxy>>(initialSwapState());
  const [swap, setSwap] = useState<SwapState<PDFDocumentProxy>>(initialSwapState);
  const [attempt, setAttempt] = useState(0);
  const doc = swap.current?.doc ?? null;
  const [pageSizes, setPageSizes] = useState<PageSize[]>([]);
  const [zoom, setZoom] = useState<ZoomSetting>(FIT.WIDTH);
  const [range, setRange] = useState({ start: 0, end: -1 });
  const [currentIndex, setCurrentIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMiss, setSearchMiss] = useState(false);

  const pendingAnchor = useRef<ScrollAnchor | null>(null);
  const viewports = useRef(new Map<number, PageViewport>());
  const textCache = useRef(new Map<number, string>());

  const scale = resolveScale(zoom, pageSizes[currentIndex] ?? pageSizes[0], size);
  const layout = useMemo(() => computeLayout(pageSizes, scale), [pageSizes, scale]);
  const layoutRef = useRef(layout);

  /* ----- candidate loading: swap only if PDF.js opens the new PDF (FR-07) ----- */
  const sourceKey = source?.key ?? null;
  const sourceUrl = source?.url ?? null;
  useEffect(() => {
    if (!sourceKey || !sourceUrl) return;
    if (!needsLoad(swapRef.current, sourceKey, { retryFailed: attempt > 0 })) return;
    const commit = (next: SwapState<PDFDocumentProxy>) => {
      swapRef.current = next;
      setSwap(next);
    };
    const controller = new AbortController();
    swapRef.current = beginCandidate(swapRef.current, sourceKey);
    void (async () => {
      setSwap(swapRef.current);
      try {
        const next = await loadCandidatePdf({ key: sourceKey, url: sourceUrl }, controller.signal);
        if (controller.signal.aborted) {
          void next.destroy();
          return;
        }
        const first = (await next.getPage(1)).getViewport({ scale: 1 });
        const result = candidateLoaded(swapRef.current, sourceKey, next);
        if (result.state.current?.doc !== next) {
          void next.destroy(); // superseded by a newer candidate
          return;
        }
        // Keep the reading position (page + fraction), clamped if the page count shrank.
        const el = scrollRef.current;
        if (el && layoutRef.current.offsets.length > 0) pendingAnchor.current = captureAnchor(layoutRef.current, el.scrollTop);
        viewports.current.clear();
        textCache.current.clear();
        setPageSizes(Array.from({ length: next.numPages }, () => ({ width: first.width, height: first.height })));
        // The replaced document is destroyed by the [doc] effect below, after React commits.
        commit(result.state);
      } catch {
        // Aborted: the cleanup already cleared the pending key (and a re-run may own it now).
        if (!controller.signal.aborted) commit(candidateFailed(swapRef.current, sourceKey));
      }
    })();
    return () => {
      controller.abort();
      swapRef.current = candidateAborted(swapRef.current, sourceKey);
    };
  }, [sourceKey, sourceUrl, attempt]);

  // Destroy a document once it has been replaced (or on unmount).
  useEffect(() => () => void doc?.destroy(), [doc]);

  const loading = swap.pendingKey !== null;
  const loadFailed = swap.failedKey !== null && swap.failedKey === sourceKey;

  /* ----- scrolling / virtualisation ----- */
  const updateRange = useCallback(() => {
    const el = scrollRef.current;
    const current = layoutRef.current;
    if (!el) return;
    const next = visibleRange(current, el.scrollTop, el.clientHeight, 1);
    setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    setCurrentIndex(pageIndexAt(current, el.scrollTop + el.clientHeight / 3));
  }, []);

  useLayoutEffect(() => {
    layoutRef.current = layout;
    const el = scrollRef.current;
    if (el && pendingAnchor.current) {
      el.scrollTop = anchorToScrollTop(layout, pendingAnchor.current);
      pendingAnchor.current = null;
    }
    updateRange();
  }, [layout, updateRange, size.height]);

  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(updateRange);
  };

  const changeZoom = (next: ZoomSetting) => {
    const el = scrollRef.current;
    if (el && layout.offsets.length) pendingAnchor.current = captureAnchor(layout, el.scrollTop);
    setZoom(next);
  };

  const goToIndex = useCallback((index: number) => {
    const el = scrollRef.current;
    const current = layoutRef.current;
    if (!el || current.offsets.length === 0) return;
    const clamped = clampPageIndex(index, current.offsets.length);
    el.scrollTop = (current.offsets[clamped] ?? 0) - 8;
    setCurrentIndex(clamped);
  }, []);

  const onPageSize = useCallback((pageNumber: number, width: number, height: number) => {
    setPageSizes((prev) => {
      const existing = prev[pageNumber - 1];
      if (!existing || (Math.abs(existing.width - width) < 0.5 && Math.abs(existing.height - height) < 0.5)) return prev;
      const next = prev.slice();
      next[pageNumber - 1] = { width, height };
      return next;
    });
  }, []);

  const onViewport = useCallback((pageNumber: number, viewport: PageViewport | null) => {
    if (viewport) viewports.current.set(pageNumber, viewport);
    else viewports.current.delete(pageNumber);
  }, []);

  /* ----- search (basic: page-level, highlights matching text runs) ----- */
  const findNext = async (query: string) => {
    setSearchQuery(query);
    const needle = query.trim().toLocaleLowerCase();
    if (!doc || !needle) {
      setSearchMiss(false);
      return;
    }
    for (let step = 1; step <= doc.numPages; step++) {
      const index = (currentIndex + step) % doc.numPages;
      let text = textCache.current.get(index);
      if (text === undefined) {
        const content = await (await doc.getPage(index + 1)).getTextContent();
        text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ').toLocaleLowerCase();
        textCache.current.set(index, text);
      }
      if (text.includes(needle)) {
        setSearchMiss(false);
        goToIndex(index);
        return;
      }
    }
    setSearchMiss(true);
  };

  /* ----- inverse sync from keyboard: centre of the visible part of the current page ----- */
  const inverseSyncAtCenter = () => {
    const el = scrollRef.current;
    const pageNumber = currentIndex + 1;
    const viewport = viewports.current.get(pageNumber);
    if (!el || !viewport || !onInverseSync) return;
    const top = layout.offsets[currentIndex] ?? 0;
    const height = layout.heights[currentIndex] ?? 0;
    const visibleTop = Math.max(top, el.scrollTop);
    const visibleBottom = Math.min(top + height, el.scrollTop + el.clientHeight);
    const [x, y] = viewport.convertToPdfPoint(viewport.width / 2, (visibleTop + visibleBottom) / 2 - top);
    onInverseSync({ page: pageNumber, x: x ?? 0, y: y ?? 0 });
  };

  useImperativeHandle(
    ref,
    () => ({
      goToPage: (pageNumber) => goToIndex(pageNumber - 1),
      revealBox: async (box) => {
        const el = scrollRef.current;
        if (!doc || !el) return;
        const index = clampPageIndex(box.page - 1, doc.numPages);
        const viewport = (await doc.getPage(index + 1)).getViewport({ scale });
        const rect = pdfBoxToCssRect(viewport, box);
        el.scrollTop = Math.max(0, (layoutRef.current.offsets[index] ?? 0) + rect.top - el.clientHeight / 3);
        setCurrentIndex(index);
      },
    }),
    [doc, goToIndex, scale],
  );

  const numPages = doc?.numPages ?? 0;
  const pages = [];
  if (doc) {
    for (let i = range.start; i <= range.end; i++) {
      const pageNumber = i + 1;
      pages.push(
        <div key={pageNumber} className="absolute inset-x-0" style={{ top: layout.offsets[i], height: layout.heights[i] }}>
          <PdfPage
            doc={doc}
            pageNumber={pageNumber}
            scale={scale}
            width={layout.widths[i] ?? 0}
            height={layout.heights[i] ?? 0}
            searchQuery={searchQuery}
            boxes={highlights.filter((b) => b.page === pageNumber)}
            highlightKey={highlightKey}
            onPageSize={onPageSize}
            onViewport={onViewport}
            onInverseSync={onInverseSync}
          />
        </div>,
      );
    }
  }

  return (
    <section aria-label={t('workspace.pdf.title')} className="flex h-full min-h-0 flex-col bg-pdf-canvas">
      <PdfToolbar
        pageIndex={currentIndex}
        numPages={numPages}
        scale={scale}
        zoom={zoom}
        stale={stale && !!doc}
        loading={loading && !!doc}
        downloadUrl={doc ? downloadUrl : undefined}
        searchMiss={searchMiss}
        onGoToPage={(p) => goToIndex(p - 1)}
        onZoom={changeZoom}
        onSearch={(q) => void findNext(q)}
        onInverseSync={onInverseSync && doc ? inverseSyncAtCenter : undefined}
        onForwardSync={doc ? onForwardSync : undefined}
        onBuild={onBuild}
      />
      {loadFailed && (
        <Alert variant="destructive" className="m-2 w-auto rounded-md py-2">
          <AlertTriangleIcon aria-hidden />
          <AlertDescription>{t('workspace.pdf.loadFailed')}</AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              {t('build.pdf.retryLoad')}
            </Button>
          </AlertAction>
        </Alert>
      )}
      {banner}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        tabIndex={0}
        aria-label={t('workspace.pdf.title')}
        className="relative min-h-0 flex-1 overflow-auto outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {doc ? (
          <div className="relative mx-auto" style={{ height: layout.totalHeight, minWidth: (layout.widths[currentIndex] ?? 0) + 32 }}>
            {pages}
          </div>
        ) : loading ? (
          <div role="status" className="flex h-full items-center justify-center gap-2 text-muted-foreground">
            <Spinner />
            {t('workspace.pdf.loading')}
          </div>
        ) : (
          (empty ?? (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <FileIcon />
                </EmptyMedia>
                <EmptyTitle>{t('workspace.pdf.empty')}</EmptyTitle>
                <EmptyDescription>{t('workspace.pdf.emptyDescription')}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ))
        )}
      </div>
    </section>
  );
}
