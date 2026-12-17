import { CheckIcon, ChevronRightIcon, EllipsisIcon } from 'lucide-react';
import { ContextMenu, DropdownMenu } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { cn } from '@/lib/utils';

import type { MenuEntry } from './menu-entries';

const STROKE = 1.5;
export const MENU_SURFACE =
  'z-50 min-w-56 origin-(--radix-context-menu-content-transform-origin) border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-[0_8px_24px_rgb(0_0_0/0.08),0_2px_6px_rgb(0_0_0/0.04)] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.96]';
const ITEM =
  'relative flex h-8 cursor-default items-center gap-2 px-2 outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-muted data-[state=open]:bg-muted [&_svg]:size-4 [&_svg]:shrink-0';

/** ContextMenu and DropdownMenu share part names; the body is written once against either. */
type Parts = typeof ContextMenu;
const DROPDOWN = DropdownMenu as unknown as Parts;

function Entries({ P, entries }: { P: Parts; entries: MenuEntry[] }) {
  return entries.map((e) => {
    switch (e.type) {
      case 'separator':
        return <P.Separator key={e.id} className="-mx-1 my-1 h-px bg-border" />;
      case 'label':
        return (
          <P.Label key={e.id} className="px-2 pt-1.5 pb-1 text-[11.5px] text-muted-foreground">
            {e.label}
          </P.Label>
        );
      case 'sub':
        return (
          <P.Sub key={e.id}>
            <P.SubTrigger className={ITEM}>
              {e.icon && <e.icon aria-hidden strokeWidth={STROKE} className="text-muted-foreground" />}
              <span className="flex-1 truncate">{e.label}</span>
              <ChevronRightIcon aria-hidden strokeWidth={STROKE} className="text-muted-foreground" />
            </P.SubTrigger>
            <P.Portal>
              <P.SubContent sideOffset={4} className={cn(MENU_SURFACE, 'min-w-48')}>
                {e.entries.length ? (
                  <Entries P={P} entries={e.entries} />
                ) : (
                  <P.Item disabled className={ITEM}>
                    {e.empty}
                  </P.Item>
                )}
              </P.SubContent>
            </P.Portal>
          </P.Sub>
        );
      case 'item':
        return (
          <P.Item
            key={e.id}
            disabled={e.disabled}
            onSelect={(ev) => {
              if (e.checked !== undefined) ev.preventDefault();
              e.onSelect();
            }}
            className={cn(ITEM, e.destructive && 'text-error')}
          >
            {e.checked !== undefined ? (
              <CheckIcon aria-hidden strokeWidth={STROKE} className={cn(!e.checked && 'invisible')} />
            ) : (
              e.icon && <e.icon aria-hidden strokeWidth={STROKE} className={e.destructive ? 'text-error' : 'text-muted-foreground'} />
            )}
            <span className="flex-1 truncate">{e.label}</span>
          </P.Item>
        );
    }
  });
}

/** Right-click menu around one row (table row, sidebar row). `children` must accept a ref. */
export function RowContextMenu({ entries, children }: { entries: () => MenuEntry[]; children: ReactElement }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={MENU_SURFACE}>
          <Entries P={ContextMenu} entries={entries()} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** ••• trigger with the same entries as the row's right-click menu. */
export function ActionsDropdown({ label, entries, className, align = 'end', icon }: { label: string; entries: MenuEntry[]; className?: string; align?: 'start' | 'end'; icon?: ReactNode }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger aria-label={label} className={className}>
        {icon ?? <EllipsisIcon aria-hidden strokeWidth={STROKE} className="size-4" />}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align={align} sideOffset={4} className={cn(MENU_SURFACE, 'origin-(--radix-dropdown-menu-content-transform-origin)')}>
          <Entries P={DROPDOWN} entries={entries} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
