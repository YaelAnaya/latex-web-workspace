import { useDelayedFlag } from '@/lib/use-delayed-flag';
import { cn } from '@/lib/utils';
import './states.css';

const bar = 'state-pulse block h-2.5 bg-muted';
/** Deterministic widths so the skeleton does not jitter between renders. */
const width = (i: number, j: number, base = 30, spread = 45) => `${base + ((i * 17 + j * 23) % spread)}%`;

/**
 * Side-panel skeleton (chosen "Esqueleto"): appears only after 150 ms, rows shaped like the panel's
 * content (tree lines, entries), staggered pulse.
 */
export function PanelSkeleton({ rows = 8, variant = 'lines', label }: { rows?: number; variant?: 'lines' | 'tree' | 'entries'; label: string }) {
  const shown = useDelayedFlag(true, 150);
  return (
    <div role="status" aria-label={label} className="py-1">
      {shown &&
        Array.from({ length: rows }, (_, i) =>
          variant === 'entries' ? (
            <div key={i} aria-hidden className="flex gap-2 border-b border-border/70 px-3 py-2.5 animate-in fade-in-0 duration-200">
              <span className="mt-0.5 h-2.5 w-6 shrink-0 bg-muted" />
              <span className="flex-1 space-y-1.5">
                <span className={bar} style={{ width: width(i, 1, 70, 25), animationDelay: `${i * 80}ms` }} />
                <span className={bar} style={{ width: width(i, 2, 40, 35), animationDelay: `${i * 80 + 40}ms` }} />
                <span className={cn(bar, 'h-2 w-24')} />
              </span>
            </div>
          ) : (
            <div key={i} aria-hidden className="flex h-7 items-center gap-2 pr-3 animate-in fade-in-0 duration-200" style={{ paddingLeft: 12 + (variant === 'tree' ? ((i * 7) % 3) * 14 : 0) }}>
              <span className="size-3.5 shrink-0 bg-muted" />
              <span className={bar} style={{ width: width(i, 0, 35, 45), animationDelay: `${i * 70}ms` }} />
            </div>
          ),
        )}
    </div>
  );
}

/** Table skeleton rows: one bar per column, widths stable per cell; shown after 150 ms. */
export function SkeletonTableRows({ columns, rows = 7, selectable, actions, cellClass }: { columns: readonly { align?: 'left' | 'right'; className?: string }[]; rows?: number; selectable: boolean; actions: boolean; cellClass: string }) {
  const shown = useDelayedFlag(true, 150);
  if (!shown) return null;
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <tr key={`skeleton-${i}`} aria-hidden className="animate-in fade-in-0 duration-200">
          {selectable && (
            <td className={cn(cellClass, 'w-10 pr-0 pl-4')}>
              <span className="block size-4 bg-muted" />
            </td>
          )}
          {columns.map((c, j) => (
            <td key={j} className={cn(cellClass, c.className)}>
              <span className={cn(bar, c.align === 'right' && 'ml-auto')} style={{ width: width(i, j, j === 0 ? 50 : 30), animationDelay: `${i * 80}ms` }} />
            </td>
          ))}
          {actions && <td className={cellClass} />}
        </tr>
      ))}
    </>
  );
}
