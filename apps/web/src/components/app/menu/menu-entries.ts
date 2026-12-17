import type { LucideIcon } from 'lucide-react';

/**
 * One action model for a row, rendered both as its right-click menu and as its ••• menu, so the two
 * never drift. Styled like the editor's context menu (square surface, 32px items).
 */
export type MenuEntry =
  | {
      type: 'item';
      id: string;
      label: string;
      icon?: LucideIcon;
      onSelect: () => void;
      destructive?: boolean;
      disabled?: boolean;
      /** Toggle-like items (e.g. workspace membership): shows a check and keeps the menu open. */
      checked?: boolean;
    }
  | { type: 'sub'; id: string; label: string; icon?: LucideIcon; entries: MenuEntry[]; empty?: string }
  | { type: 'separator'; id: string }
  | { type: 'label'; id: string; label: string };

/** Groups separated by a line; empty groups are skipped. */
export function withSeparators(groups: MenuEntry[][]): MenuEntry[] {
  return groups
    .filter((g) => g.length)
    .flatMap((g, i) => (i === 0 ? g : [{ type: 'separator' as const, id: `sep-${i}` }, ...g]));
}
