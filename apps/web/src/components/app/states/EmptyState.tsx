import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Illustration, type IllustrationKind } from './Illustration';

const enter = 'animate-in fade-in-0 slide-in-from-bottom-1 fill-mode-both duration-250 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:animate-none';

/**
 * Illustrated empty state (chosen "Ilustrado"): line-art illustration, a balanced title, one short
 * explanation and the first actions. Rare, so it earns a staggered entrance (60 ms steps).
 */
export function EmptyState({ illustration, title, description, actions, size = 'page', className }: { illustration: IllustrationKind; title: string; description?: string; actions?: ReactNode; size?: 'page' | 'panel'; className?: string }) {
  const page = size === 'page';
  return (
    <div className={cn('mx-auto flex max-w-sm flex-col items-center px-6 text-center', page ? 'py-14' : 'py-8', className)}>
      <div className={cn(enter, 'zoom-in-[0.96]')}>
        <Illustration kind={illustration} className={page ? 'h-24' : 'h-16'} />
      </div>
      <p className={cn('font-semibold text-balance', page ? 'mt-5 text-[16px]' : 'mt-3 text-[13px]', enter)} style={{ animationDelay: '60ms' }}>
        {title}
      </p>
      {description && (
        <p className={cn('mt-1.5 text-pretty text-muted-foreground', page ? 'text-[13px]' : 'text-[12px]', enter)} style={{ animationDelay: '120ms' }}>
          {description}
        </p>
      )}
      {actions && (
        <div className={cn('flex flex-wrap items-center justify-center gap-2', page ? 'mt-5' : 'mt-4', enter)} style={{ animationDelay: '180ms' }}>
          {actions}
        </div>
      )}
    </div>
  );
}
