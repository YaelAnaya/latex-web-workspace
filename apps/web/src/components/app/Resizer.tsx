import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clamp } from '@/lib/clamp';
import { cn } from '@/lib/utils';

/** One easing and one duration for every panel size change (open, close, snap, reset, keys). */
export const PANEL_MOTION = 'duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none';

export interface ResizerProps {
  /** `vertical` separator splits left/right (drag horizontally). */
  orientation: 'vertical' | 'horizontal';
  label: string;
  value: number;
  min: number;
  max: number;
  /** +1 when the resized pane sits before the handle (drag right/down grows it), -1 when after. */
  sign?: 1 | -1;
  /** Keyboard step (px). */
  step?: number;
  defaultValue?: number;
  onChange: (value: number) => void;
  /** While true, panes must drop their size transition so the drag tracks the pointer 1:1. */
  onDraggingChange?: (dragging: boolean) => void;
  /** Releasing below this hides the pane (onCollapse). */
  collapseAt?: number;
  onCollapse?: () => void;
  /** Magnetic sizes; a release within 16px snaps to them. */
  snaps?: number[];
  className?: string;
}

/**
 * Accessible window splitter (WAI-ARIA separator): a hairline that lights up on hover, with a 9px
 * hit area. The drag follows the pointer 1:1 with friction past the limits; the release animates
 * (snap, clamp or collapse) through the panes' own transitions. Arrows/PageUp/PageDown/Home/End
 * resize, Enter or double-click resets, Escape cancels a drag.
 */
export function Resizer({ orientation, label, value, min, max, sign = 1, step = 16, defaultValue, onChange, onDraggingChange, collapseAt, onCollapse, snaps = [], className }: ResizerProps) {
  const { t } = useTranslation();
  const vertical = orientation === 'vertical';
  const drag = useRef<{ start: number; value: number; pointerId: number } | null>(null);
  const [raw, setRaw] = useState<number | null>(null);

  const setDragging = (on: boolean) => onDraggingChange?.(on);
  const end = (commit: number | null) => {
    drag.current = null;
    setRaw(null);
    setDragging(false);
    if (commit === null) return;
    if (collapseAt !== undefined && onCollapse && commit < collapseAt) return onCollapse();
    const next = clamp(commit, min, max);
    onChange(snaps.find((s) => Math.abs(s - next) <= 16) ?? next);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' && drag.current) {
      const start = drag.current.value;
      end(null);
      onChange(start);
      return;
    }
    const grow = vertical ? (sign === 1 ? 'ArrowRight' : 'ArrowLeft') : sign === 1 ? 'ArrowDown' : 'ArrowUp';
    const shrink = vertical ? (sign === 1 ? 'ArrowLeft' : 'ArrowRight') : sign === 1 ? 'ArrowUp' : 'ArrowDown';
    const set = (v: number) => onChange(clamp(v, min, max));
    switch (event.key) {
      case grow:
        set(value + step);
        break;
      case shrink:
        set(value - step);
        break;
      case 'PageUp':
        set(value + step * 4);
        break;
      case 'PageDown':
        set(value - step * 4);
        break;
      case 'Home':
        set(min);
        break;
      case 'End':
        set(max);
        break;
      case 'Enter':
        if (defaultValue !== undefined) set(defaultValue);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const collapsing = raw !== null && collapseAt !== undefined && onCollapse !== undefined && raw < collapseAt;

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      data-dragging={raw !== null || undefined}
      title={t('workspace.resize.hint')}
      onKeyDown={onKeyDown}
      onDoubleClick={() => defaultValue !== undefined && onChange(clamp(defaultValue, min, max))}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: vertical ? e.clientX : e.clientY, value, pointerId: e.pointerId };
        setRaw(value);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        const next = d.value + sign * ((vertical ? e.clientX : e.clientY) - d.start);
        setRaw(next);
        // Friction past the limits instead of a hard wall.
        onChange(next < min ? min - (min - next) * 0.35 : next > max ? max + (next - max) * 0.2 : next);
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointerId === e.pointerId) end(raw);
      }}
      onPointerCancel={() => end(raw)}
      className={cn(
        'group relative z-10 shrink-0 touch-none bg-border outline-none select-none',
        vertical ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
        className,
      )}
    >
      {/* 9px hit area without changing layout */}
      <span aria-hidden className={cn('absolute', vertical ? '-inset-x-1 inset-y-0' : '-inset-y-1 inset-x-0')} />
      {/* Indicator: 3px accent, after a short hover delay so passing through does not flash it. */}
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute bg-primary opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-hover:delay-100 group-focus-visible:opacity-100 group-data-dragging:opacity-100 group-data-dragging:delay-0',
          vertical ? 'inset-y-0 -left-px w-[3px]' : 'inset-x-0 -top-px h-[3px]',
          collapsing && 'bg-warning',
        )}
      />
      {raw !== null && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute z-20 bg-foreground px-1.5 py-0.5 text-[11px] whitespace-nowrap text-background tabular-nums shadow-md animate-in fade-in-0 zoom-in-[0.96] duration-150',
            vertical ? 'top-1/2 left-2.5 -translate-y-1/2' : '-top-7 left-1/2 -translate-x-1/2',
            collapsing && 'bg-warning text-background',
          )}
        >
          {collapsing ? t('workspace.resize.releaseToHide') : `${Math.round(value)} px`}
        </span>
      )}
    </div>
  );
}
