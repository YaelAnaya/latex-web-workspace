import type { PDFDocumentProxy, PageViewport } from 'pdfjs-dist';
import { AlertTriangleIcon, FileIcon } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PANEL_MOTION, Resizer } from '@/components/app/Resizer';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import type { SyncBox } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { useElementSize } from '@/lib/use-element-size';
import { useLayoutStore } from '@/stores/layout-store';
import { pdfBoxToCssRect, type PdfPagePoint } from '../lib/coordinates';
import {
  anchorToScrollTop,
  captureAnchor,
  captureZoomAnchor,
  clampPageIndex,
  computeLayout,
  FIT,
  pageIndexAt,
  resolveScale,
  stepZoom,
  visibleRange,
  wheelZoomScale,
  zoomAnchorToScroll,
  type PageSize,
  type ScrollAnchor,
  type ZoomAnchor,
  type ZoomSetting,
} from '../lib/layout';
import { beginCandidate, candidateAborted, candidateFailed, candidateLoaded, initialSwapState, needsLoad, type SwapState } from '../lib/pdf-swap';
import { loadCandidatePdf, type PdfSource } from '../lib/pdfjs';
import { inverseRequestFromClick } from '../lib/sync';
import { squash, type TextAnchor } from '../lib/text-anchor';
import { PdfContextMenu } from './PdfContextMenu';
import { PdfPage, type PdfMark } from './PdfPage';
import { PdfThumbnails } from './PdfThumbnails';
import { PdfToolbar } from './PdfToolbar';
import { PdfZoomControls } from './PdfZoomControls';
import '@/components/app/states/states.css';
import './pdf-viewer.css';

export interface PdfViewerHandle {
  /** Forward SyncTeX: scroll so the first box is visible. */
  revealBox(box: SyncBox): Promise<void>;
  goToPage(pageNumber: number): void;
  /** The page a passage is on, looking through the whole document; null when it is not there. */
  findPage(anchor: TextAnchor): Promise<number | null>;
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
  /** Floating layer over the pages (e.g. the build-failure toast). */
  overlay?: React.ReactNode;
  /** Status shown in the toolbar (e.g. the deferred "Building · 2.1 s" indicator). */
  activity?: React.ReactNode;
  /** Whether the PDF comes from LaTeX sources (the menu offers to go to them). */
  hasSource?: boolean;
  /** Page to open the first document on. */
  initialPage?: number;
  /** The page being read (1-based), once there is a document. */
  onPageChange?: ((pageNumber: number) => void) | undefined;
  /** Passages highlighted by the reader (ADR-0017). */
  marks?: readonly PdfMark[];
  onMarkLocated?: ((id: string, found: boolean) => void) | undefined;
  ref?: React.Ref<PdfViewerHandle>;
}

const EMPTY_BOXES: readonly SyncBox[] = [];
const NO_MARKS: readonly PdfMark[] = [];
const THUMBNAILS = { MIN: 88, MAX: 200, DEFAULT: 112, COLLAPSE_AT: 64 } as const;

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
  overlay,
  activity,
  hasSource = true,
  initialPage = 1,
  onPageChange,
  marks = NO_MARKS,
  onMarkLocated,
  ref,
}: PdfViewerProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(scrollRef);

  // `swapRef` is the source of truth for the async loader; `swap` mirrors it for rendering.
  const swapRef = useRef<SwapState<PDFDocumentProxy>>(initialSwapState());
  const [swap, setSwap] = useState<SwapState<PDFDocumentProxy>>(initialSwapState);
  /** Documents committed so far: only replacements (2nd+) cross-fade. */
  const [swaps, setSwaps] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const doc = swap.current?.doc ?? null;
  const [pageSizes, setPageSizes] = useState<PageSize[]>([]);
  const [zoom, setZoom] = useState<ZoomSetting>(FIT.WIDTH);
  const [range, setRange] = useState({ start: 0, end: -1 });
  const [currentIndex, setCurrentIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMiss, setSearchMiss] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const thumbnailsOpen = useLayoutStore((s) => s.pdfThumbnails);
  const [thumbSize, setThumbSize] = useState<number>(THUMBNAILS.DEFAULT);
  const [thumbDragging, setThumbDragging] = useState(false);
  // Thumbnails stay mounted while the strip animates closed, then unmount (frees the canvases).
  const [thumbsMounted, setThumbsMounted] = useState(thumbnailsOpen);
  const [menu, setMenu] = useState<{ point: PdfPagePoint | null; text: string }>({ point: null, text: '' });

  const pendingAnchor = useRef<ScrollAnchor | null>(initialPage > 1 ? { pageIndex: initialPage - 1, fraction: 0 } : null);
  /** Pointer-anchored (wheel/pinch) zoom: applied in the layout effect once the new scale is laid out. */
  const zoomAnchor = useRef<ZoomAnchor | null>(null);
  /** Scale requested by wheel events not yet committed (several can arrive per frame). */
  const requestedScale = useRef<number | null>(null);
  const viewports = useRef(new Map<number, PageViewport>());
  const textCache = useRef(new Map<number, string>());

  const scale = resolveScale(zoom, pageSizes[currentIndex] ?? pageSizes[0], size);
  const layout = useMemo(() => computeLayout(pageSizes, scale), [pageSizes, scale]);
  const layoutRef = useRef(layout);
  const scaleRef = useRef(scale);
  const showThumbnails = thumbnailsOpen && !!doc;

  if (showThumbnails && !thumbsMounted) setThumbsMounted(true);
  useEffect(() => {
    if (showThumbnails || !thumbsMounted) return;
    const timer = window.setTimeout(() => setThumbsMounted(false), 300);
    return () => window.clearTimeout(timer);
  }, [showThumbnails, thumbsMounted]);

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
        setSwaps((n) => n + 1);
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

  const reportPage = useEffectEvent((pageNumber: number) => onPageChange?.(pageNumber));
  useEffect(() => {
    if (doc) reportPage(currentIndex + 1);
  }, [doc, currentIndex]);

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
    scaleRef.current = scale;
    requestedScale.current = null;
    const el = scrollRef.current;
    if (el && zoomAnchor.current) {
      const target = zoomAnchorToScroll(layout, zoomAnchor.current, el.scrollWidth);
      el.scrollLeft = target.left;
      el.scrollTop = target.top;
      zoomAnchor.current = null;
      pendingAnchor.current = null;
    } else if (el && pendingAnchor.current && layout.offsets.length > 0) {
      el.scrollTop = anchorToScrollTop(layout, pendingAnchor.current);
      pendingAnchor.current = null;
    }
    updateRange();
  }, [layout, scale, updateRange, size.height]);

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

  const setThumbnails = (open: boolean) => useLayoutStore.setState({ pdfThumbnails: open });

  /* ----- ⌘/Ctrl + wheel and trackpad pinch (Chrome sends pinch as ctrl+wheel): zoom around the pointer ----- */
  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault(); // never let the browser zoom the whole page
    const el = scrollRef.current;
    if (!el || layoutRef.current.offsets.length === 0) return;
    const base = requestedScale.current ?? scaleRef.current;
    const next = wheelZoomScale(base, event.deltaY);
    if (Math.abs(next - base) < 1e-6) return;
    const rect = el.getBoundingClientRect();
    zoomAnchor.current = captureZoomAnchor(layoutRef.current, el, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    requestedScale.current = next;
    setZoom(next);
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const listener = (event: WheelEvent) => onWheel(event);
    el.addEventListener('wheel', listener, { passive: false });
    return () => el.removeEventListener('wheel', listener);
  }, []);

  /* ----- ⌘= ⌘+ ⌘− ⌘0 / ⌘F only while the pointer or focus is in this pane (they must not hijack the editor) ----- */
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const root = rootRef.current;
    if (!root || !(event.metaKey || event.ctrlKey) || event.altKey) return;
    const focused = root.contains(document.activeElement);
    if (!focused && !root.matches(':hover')) return;
    if (event.key === '=' || event.key === '+') changeZoom(stepZoom(scaleRef.current, 1));
    else if (event.key === '-' || event.key === '−') changeZoom(stepZoom(scaleRef.current, -1));
    else if (event.key === '0') changeZoom(FIT.WIDTH);
    else if (event.key.toLowerCase() === 'f' && focused && doc) setSearchOpen(true);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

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
      findPage: async ({ quote }) => {
        const wanted = squash(quote);
        for (let page = 1; doc && page <= doc.numPages; page++) {
          const { items } = await (await doc.getPage(page)).getTextContent();
          if (squash(items.map((item) => ('str' in item ? item.str : '')).join('')).includes(wanted)) return page;
        }
        return null;
      },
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

  // Grouped once: a page places its marks again only when they change.
  const marksByPage = useMemo(() => {
    const byPage = new Map<number, PdfMark[]>();
    for (const mark of marks) byPage.set(mark.page, [...(byPage.get(mark.page) ?? []), mark]);
    return byPage;
  }, [marks]);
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
            marks={marksByPage.get(pageNumber)}
            onMarkLocated={onMarkLocated}
          />
        </div>,
      );
    }
  }

  /* ----- context menu: remember the clicked point and selection before the menu takes focus ----- */
  const onContextMenu = (event: React.MouseEvent) => {
    const pageEl = (event.target as Element).closest<HTMLElement>('[data-page-number]');
    let point: PdfPagePoint | null = null;
    if (pageEl && onInverseSync) {
      const pageNumber = Number(pageEl.dataset.pageNumber);
      const viewport = viewports.current.get(pageNumber);
      if (viewport && Math.abs(viewport.scale - scale) < 1e-6) {
        const { page, x, y } = inverseRequestFromClick(viewport, pageEl.getBoundingClientRect(), pageNumber, event.clientX, event.clientY);
        point = { page, x, y };
      }
    }
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const text = selection && anchor && scrollRef.current?.contains(anchor) ? selection.toString() : '';
    setMenu({ point, text });
  };

  const download = () => {
    if (!downloadUrl) return;
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = '';
    link.click();
  };

  return (
    <section ref={rootRef} aria-label={t('editor.pdf.title')} className="flex h-full min-h-0 flex-col bg-pdf-canvas">
      <PdfToolbar
        pageIndex={currentIndex}
        numPages={numPages}
        stale={stale && !!doc}
        loading={loading && !!doc}
        downloadUrl={doc ? downloadUrl : undefined}
        searchMiss={searchMiss}
        searchOpen={searchOpen}
        thumbnailsOpen={thumbnailsOpen}
        onSearchOpenChange={setSearchOpen}
        onToggleThumbnails={() => setThumbnails(!thumbnailsOpen)}
        onGoToPage={(p) => goToIndex(p - 1)}
        onSearch={(q) => void findNext(q)}
        onInverseSync={onInverseSync && doc ? inverseSyncAtCenter : undefined}
        onForwardSync={doc ? onForwardSync : undefined}
        onBuild={onBuild}
        activity={activity}
      />
      {loadFailed && (
        <Alert variant="destructive" className="m-2 w-auto rounded-md py-2">
          <AlertTriangleIcon aria-hidden />
          <AlertDescription>{t('editor.pdf.loadFailed')}</AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              {t('build.pdf.retryLoad')}
            </Button>
          </AlertAction>
        </Alert>
      )}
      {banner}
      <div className="relative flex min-h-0 flex-1">
        {overlay}
        {doc && <PdfZoomControls scale={scale} zoom={zoom} onZoom={changeZoom} />}
        <aside
          aria-label={t('editor.pdf.thumbnails')}
          inert={!showThumbnails}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === 'width' && !showThumbnails) setThumbsMounted(false);
          }}
          className={cn('shrink-0 overflow-hidden bg-surface', !thumbDragging && cn('transition-[width]', PANEL_MOTION))}
          style={{ width: showThumbnails ? thumbSize : 0 }}
        >
          <div className="h-full" style={{ width: thumbSize }}>
            {doc && thumbsMounted && <PdfThumbnails doc={doc} pageSizes={pageSizes} currentIndex={currentIndex} onGoToPage={goToIndex} />}
          </div>
        </aside>
        {showThumbnails && (
          <Resizer
            orientation="vertical"
            sign={1}
            label={t('editor.pdf.thumbnailsResize')}
            value={thumbSize}
            min={THUMBNAILS.MIN}
            max={THUMBNAILS.MAX}
            defaultValue={THUMBNAILS.DEFAULT}
            onChange={setThumbSize}
            onDraggingChange={setThumbDragging}
            collapseAt={THUMBNAILS.COLLAPSE_AT}
            onCollapse={() => {
              setThumbnails(false);
              setThumbSize(THUMBNAILS.DEFAULT);
            }}
          />
        )}
        <PdfContextMenu
          canGoToSource={hasSource ? menu.point !== null : undefined}
          hasSelection={menu.text.length > 0}
          thumbnailsOpen={thumbnailsOpen}
          hasDownload={!!doc && !!downloadUrl}
          onGoToSource={() => menu.point && onInverseSync?.(menu.point)}
          onCopy={() => void navigator.clipboard?.writeText(menu.text).catch(() => undefined)}
          onZoomIn={() => changeZoom(stepZoom(scale, 1))}
          onZoomOut={() => changeZoom(stepZoom(scale, -1))}
          onFitWidth={() => changeZoom(FIT.WIDTH)}
          onToggleThumbnails={() => setThumbnails(!thumbnailsOpen)}
          onSearch={() => setSearchOpen(true)}
          onDownload={download}
        >
          <div
            ref={scrollRef}
            onScroll={onScroll}
            onContextMenu={onContextMenu}
            tabIndex={0}
            aria-label={t('editor.pdf.title')}
            className="relative min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {doc ? (
              // A replacement PDF (after a build) arrives with a short blur cross-fade; the first one does not animate.
              <div key={swap.current?.key ?? 'doc'} className={cn('relative mx-auto', swaps > 1 && 'state-blur-in')} style={{ height: layout.totalHeight, minWidth: (layout.widths[currentIndex] ?? 0) + 32 }}>
                {pages}
              </div>
            ) : loading ? (
              <div role="status" className="flex h-full items-center justify-center gap-2 text-muted-foreground">
                <Spinner />
                {t('editor.pdf.loading')}
              </div>
            ) : (
              (empty ?? (
                <Empty className="h-full">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <FileIcon />
                    </EmptyMedia>
                    <EmptyTitle>{t('editor.pdf.empty')}</EmptyTitle>
                    <EmptyDescription>{t('editor.pdf.emptyDescription')}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ))
            )}
          </div>
        </PdfContextMenu>
      </div>
    </section>
  );
}
