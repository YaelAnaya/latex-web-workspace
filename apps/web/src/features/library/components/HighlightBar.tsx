import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { describeRange, type TextAnchor } from '@/features/viewer/lib/text-anchor';
import type { AnnotationColor } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { ANNOTATION_BG, ANNOTATION_COLORS } from '../lib/annotation-color';

interface Picked {
  page: number;
  anchor: TextAnchor;
  left: number;
  top: number;
}

/** What is selected inside one page of `root`. */
function picked(root: HTMLElement | null): Picked | null {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const page = range.startContainer.parentElement?.closest<HTMLElement>('[data-page-number]');
  const layer = page?.querySelector('.pdf-text-layer');
  if (!page || !layer || !root.contains(page)) return null;
  const anchor = describeRange(layer, range);
  if (!anchor) return null;
  const box = range.getBoundingClientRect();
  return { page: Number(page.dataset.pageNumber), anchor, left: box.left + box.width / 2, top: box.top };
}

/** Colours to highlight the selected text with, next to it. */
export function HighlightBar({ within, onPick }: { within: RefObject<HTMLElement | null>; onPick: (page: number, anchor: TextAnchor, color: AnnotationColor) => void }) {
  const { t } = useTranslation();
  const [at, setAt] = useState<Picked | null>(null);
  useEffect(() => {
    const show = () => setAt(picked(within.current));
    const hide = () => {
      if (window.getSelection()?.isCollapsed) setAt(null);
    };
    const root = within.current;
    document.addEventListener('pointerup', show);
    document.addEventListener('keyup', show);
    document.addEventListener('selectionchange', hide);
    // The bar does not follow the page: it goes away.
    const away = () => setAt(null);
    root?.addEventListener('scroll', away, true);
    return () => {
      document.removeEventListener('pointerup', show);
      document.removeEventListener('keyup', show);
      document.removeEventListener('selectionchange', hide);
      root?.removeEventListener('scroll', away, true);
    };
  }, [within]);
  if (!at) return null;
  return (
    <div
      role="toolbar"
      aria-label={t('views.library.reader.highlight')}
      // Pressing it must not clear the selection.
      onPointerDown={(e) => e.preventDefault()}
      style={{ left: Math.max(76, Math.min(at.left, window.innerWidth - 76)), top: Math.max(8, at.top - 42) }}
      className="fixed z-50 flex -translate-x-1/2 border border-border bg-popover p-0.5 shadow-[0_8px_24px_rgb(0_0_0/0.12)]"
    >
      {ANNOTATION_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={t(`views.library.reader.colors.${color}`)}
          title={t(`views.library.reader.colors.${color}`)}
          onClick={() => {
            onPick(at.page, at.anchor, color);
            window.getSelection()?.removeAllRanges();
            setAt(null);
          }}
          className="grid size-8 place-items-center outline-none hover:bg-muted focus-visible:bg-muted active:scale-[0.96]"
        >
          <span aria-hidden className={cn('size-4', ANNOTATION_BG[color])} />
        </button>
      ))}
    </div>
  );
}
