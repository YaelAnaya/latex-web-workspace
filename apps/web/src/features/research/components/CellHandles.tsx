import { useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export interface Size {
  w: number;
  h: number;
}
interface DragProps {
  /** The size when the drag starts, in px. */
  measure: (handle: HTMLElement) => Size;
  onSize: (size: Size, handle: HTMLElement) => void;
  onReset: () => void;
}

/** A drag that follows the pointer 1:1, from the size it had. */
function useDrag({ measure, onSize }: Pick<DragProps, 'measure' | 'onSize'>) {
  const drag = useRef<(Size & { x: number; y: number }) | null>(null);
  const [active, setActive] = useState(false);
  const stop = () => {
    drag.current = null;
    setActive(false);
  };
  return {
    active,
    cancel: (handle: HTMLElement) => {
      if (!drag.current) return false;
      onSize(drag.current, handle);
      stop();
      return true;
    },
    handlers: {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, ...measure(e.currentTarget) };
        setActive(true);
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        const d = drag.current;
        if (d) onSize({ w: d.w + e.clientX - d.x, h: d.h + e.clientY - d.y }, e.currentTarget);
      },
      onPointerUp: stop,
      onPointerCancel: stop,
    },
  };
}

interface EdgeProps extends DragProps {
  orientation: 'vertical' | 'horizontal';
  /** Without a name it is one more place to grab an edge that the keyboard already reaches. */
  label?: string;
  value?: number;
  max?: number;
  valueText?: string;
  className?: string;
  style?: CSSProperties;
}

/** The edge of a cell (WAI-ARIA separator): drag or arrows, Enter or double click to reset, Escape to cancel a drag. */
export function Edge({ orientation, label, value = 0, max = 100, valueText, measure, onSize, onReset, className, style }: EdgeProps) {
  const { t } = useTranslation();
  const { active, cancel, handlers } = useDrag({ measure, onSize });
  const vertical = orientation === 'vertical';
  return (
    <div
      {...(label ? { role: 'separator', tabIndex: 0, 'aria-label': label, 'aria-orientation': orientation, 'aria-valuenow': Math.round(value), 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuetext': valueText } : { 'aria-hidden': true })}
      title={t('editor.resize.hint')}
      data-dragging={active || undefined}
      style={style}
      onDoubleClick={onReset}
      {...handlers}
      onKeyDown={(e) => {
        const by = { [vertical ? 'ArrowRight' : 'ArrowDown']: 16, [vertical ? 'ArrowLeft' : 'ArrowUp']: -16 }[e.key];
        const size = measure(e.currentTarget);
        if (e.key === 'Escape') {
          if (!cancel(e.currentTarget)) return;
          e.stopPropagation();
        } else if (e.key === 'Enter') onReset();
        else if (by) onSize({ w: size.w + by, h: size.h + by }, e.currentTarget);
        else return;
        e.preventDefault();
      }}
      className={cn('group/edge absolute touch-none outline-none select-none', vertical ? 'inset-y-0 cursor-col-resize' : 'inset-x-0 cursor-row-resize', className)}
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute bg-primary opacity-0 group-hover/edge:opacity-100 group-focus-visible/edge:opacity-100 group-data-dragging/edge:opacity-100',
          vertical ? 'inset-y-0 left-1/2 w-0.5 -translate-x-1/2' : 'inset-x-0 top-1/2 h-0.5 -translate-y-1/2',
        )}
      />
    </div>
  );
}

/** The corner of a cell: its width and its height in one drag. The keyboard has the two edges. */
export function Corner({ measure, onSize, onReset }: DragProps) {
  const { t } = useTranslation();
  const { active, handlers } = useDrag({ measure, onSize });
  return (
    <span
      aria-hidden
      data-corner
      title={t('editor.resize.hint')}
      onDoubleClick={onReset}
      {...handlers}
      className={cn('absolute right-0 bottom-0 z-[5] size-3 cursor-nwse-resize touch-none border-r-2 border-b-2 border-transparent hover:border-primary', active && 'border-primary')}
    />
  );
}
