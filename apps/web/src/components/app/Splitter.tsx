import { useRef } from 'react';
import { clamp } from '@/lib/clamp';
import { cn } from '@/lib/utils';

export interface SplitterProps {
  /** `vertical` separator splits left/right (drag horizontally). */
  orientation: 'vertical' | 'horizontal';
  label: string;
  value: number;
  min: number;
  max: number;
  /** Keyboard step in the same unit as value. */
  step?: number;
  /** Converts a pointer delta (px) into the new value. */
  onDrag: (startValue: number, deltaPx: number) => number;
  onChange: (value: number) => void;
  /** Value to restore on Enter/double-click. */
  defaultValue?: number;
  className?: string;
}

/**
 * Accessible window splitter (WAI-ARIA "separator" pattern): focusable,
 * arrows/PageUp/PageDown/Home/End resize, Enter resets; pointer drag too.
 * Never drag-only (UX brief §5).
 */
export function Splitter({ orientation, label, value, min, max, step = 16, onDrag, onChange, defaultValue, className }: SplitterProps) {
  const drag = useRef<{ start: number; value: number; pointerId: number } | null>(null);
  const vertical = orientation === 'vertical';

  const set = (next: number) => onChange(clamp(next, min, max));

  const onKeyDown = (event: React.KeyboardEvent) => {
    const dec = vertical ? 'ArrowLeft' : 'ArrowUp';
    const inc = vertical ? 'ArrowRight' : 'ArrowDown';
    const big = step * 4;
    switch (event.key) {
      case dec:
        set(value - step);
        break;
      case inc:
        set(value + step);
        break;
      case 'PageUp':
        set(value - big);
        break;
      case 'PageDown':
        set(value + big);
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

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={Math.round(value * 100) / 100}
      aria-valuemin={min}
      aria-valuemax={max}
      onKeyDown={onKeyDown}
      onDoubleClick={() => defaultValue !== undefined && set(defaultValue)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: vertical ? e.clientX : e.clientY, value, pointerId: e.pointerId };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        set(onDrag(d.value, (vertical ? e.clientX : e.clientY) - d.start));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      className={cn(
        'group relative z-10 shrink-0 touch-none bg-border outline-none transition-colors duration-100 hover:bg-primary focus-visible:bg-primary',
        vertical ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
        className,
      )}
    >
      {/* Enlarged hit area (≥ 7px) without changing layout */}
      <span aria-hidden className={cn('absolute', vertical ? 'inset-y-0 -inset-x-[3px]' : 'inset-x-0 -inset-y-[3px]')} />
    </div>
  );
}
