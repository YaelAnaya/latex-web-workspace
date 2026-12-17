import { cn } from '@/lib/utils';

/**
 * One-line text that truncates in the middle, keeping the end visible (paths and file names differ at
 * the end: `src/document/main…final.tex`). The full value is in the title.
 */
export function MiddleTruncate({ text, tail = 14, className }: { text: string; tail?: number; className?: string }) {
  if (text.length <= tail + 4) {
    return (
      <span className={cn('block truncate', className)} title={text}>
        {text}
      </span>
    );
  }
  return (
    <span className={cn('flex min-w-0 whitespace-nowrap', className)} title={text}>
      <span className="min-w-0 truncate">{text.slice(0, -tail)}</span>
      <span className="shrink-0">{text.slice(-tail)}</span>
    </span>
  );
}
