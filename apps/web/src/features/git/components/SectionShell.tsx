import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { cn } from '@/lib/utils';

export interface SectionShellProps {
  title: string;
  count?: number | undefined;
  defaultOpen?: boolean;
  /** Right-aligned controls (kept outside the toggle button). */
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

/** Collapsible panel section: a disclosure button with an optional count and trailing actions. */
export function SectionShell({ title, count, defaultOpen = true, actions, children, className }: SectionShellProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className={cn('border-t border-border', className)}>
      <div className="group/section flex h-7 items-center pr-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1 text-left text-[12px] font-semibold text-muted-foreground uppercase tracking-wide outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <Chevron aria-hidden className="size-4 shrink-0" />
          <span className="truncate">{title}</span>
          {count !== undefined && (
            <span className="ml-1 rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-foreground">{count}</span>
          )}
        </button>
        {actions}
      </div>
      <div id={bodyId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
