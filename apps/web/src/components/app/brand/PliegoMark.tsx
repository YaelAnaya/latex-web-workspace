import { BOX, ICON_OPTIONS, markPath, SILHOUETTE } from '@/lib/brand/pliego';
import { cn } from '@/lib/utils';

const PAD = 8;
const SIZE = Math.max(BOX.w, BOX.h) + PAD * 2;
const OFFSET = `translate(${(SIZE - BOX.w) / 2} ${(SIZE - BOX.h) / 2})`;
/** Computed once: the icon-weight dither reads at 24–32 px. */
const DOTS = markPath(ICON_OPTIONS);

/**
 * The Pliego mark (dithered folded sheet) drawn in `currentColor`, so it follows the theme: dark
 * dots on light surfaces, light dots in dark mode.
 */
export function PliegoMark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title} className={cn('shrink-0', className)}>
      <path fill="currentColor" opacity={0.16} transform={OFFSET} d={SILHOUETTE} />
      <path fill="currentColor" transform={OFFSET} d={DOTS} />
    </svg>
  );
}
