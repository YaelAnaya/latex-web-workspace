import { Popover } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { MENU_SURFACE } from './menu/ActionMenu';

/** Body of a popover that holds controls: the surface of the menus, without their padding. */
export function PopoverSurface({ label, align = 'start', className, children }: { label: string; align?: 'start' | 'end'; className?: string; children: ReactNode }) {
  return (
    <Popover.Portal>
      <Popover.Content aria-label={label} align={align} sideOffset={4} collisionPadding={12} className={cn(MENU_SURFACE, 'origin-(--radix-popover-content-transform-origin) p-0 outline-none', className)}>
        {children}
      </Popover.Content>
    </Popover.Portal>
  );
}
