import { Columns3Icon, LayoutPanelTopIcon, PanelsTopLeftIcon, RectangleVerticalIcon, SquareIcon, type LucideIcon } from 'lucide-react';
import { LAYOUT_PRESETS, type LayoutPreset } from '@/stores/layout-store';

/** Layout modes in ⌃1–⌃4 order, each with its lucide layout icon (no illustrations). */
export const PRESET_ORDER: LayoutPreset[] = ['write', 'focus', 'debug', 'read'];

export const PRESET_ICONS: Record<LayoutPreset, LucideIcon> = {
  write: Columns3Icon,
  focus: SquareIcon,
  debug: LayoutPanelTopIcon,
  read: RectangleVerticalIcon,
};

/** Icon for a layout that matches no mode. */
export const CUSTOM_LAYOUT_ICON = PanelsTopLeftIcon;

export interface Panes {
  sidebarVisible: boolean;
  editorVisible: boolean;
  pdfVisible: boolean;
  panelVisible: boolean;
}

/** The mode the panes match, if any. */
export function presetOf(panes: Panes): LayoutPreset | null {
  return (
    PRESET_ORDER.find((id) => {
      const p = LAYOUT_PRESETS[id];
      return p.sidebarVisible === panes.sidebarVisible && p.editorVisible === panes.editorVisible && p.pdfVisible === panes.pdfVisible && p.panelVisible === panes.panelVisible;
    }) ?? null
  );
}
