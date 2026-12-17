import { CheckIcon, ChevronDownIcon, FileCode2Icon, FileTextIcon, PanelBottomIcon, PanelLeftIcon, type LucideIcon } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { MENU_SURFACE } from '@/components/app/menu/ActionMenu';
import { cn } from '@/lib/utils';
import { useLayoutStore } from '@/stores/layout-store';
import { CUSTOM_LAYOUT_ICON, PRESET_ICONS, presetOf } from '../layout-presets';
import { SHORTCUT_LABELS } from '../shortcuts';

const STROKE = 1.5;
const ITEM =
  'relative flex h-8 cursor-default items-center gap-2 px-2 outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-muted [&_svg]:size-4 [&_svg]:shrink-0';

/**
 * Layout menu (chosen "Solo paneles"): one checkable item per pane, nothing repeated. The modes
 * (Escribir / Enfoque / Depurar / Leer) are not listed here: they live in ⌘K and ⌃1–⌃4, and the
 * trigger's icon shows the current one.
 */
export function LayoutMenu({ sidebarOpen, onToggleSidebar }: { sidebarOpen: boolean; onToggleSidebar: () => void }) {
  const { t } = useTranslation();
  const editorVisible = useLayoutStore((s) => s.editorVisible);
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const panelVisible = useLayoutStore((s) => s.panelVisible);
  const toggleEditor = useLayoutStore((s) => s.toggleEditor);
  const togglePdf = useLayoutStore((s) => s.togglePdf);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const preset = presetOf({ sidebarVisible: sidebarOpen, editorVisible, pdfVisible, panelVisible });
  const presetName = preset ? t(`workspace.layout.presets.${preset}`) : null;
  const TriggerIcon = preset ? PRESET_ICONS[preset] : CUSTOM_LAYOUT_ICON;

  const panes: { id: string; label: string; icon: LucideIcon; on: boolean; toggle: () => void; disabled?: boolean; kbd?: string }[] = [
    { id: 'sidebar', label: t('workspace.layout.sidebar'), icon: PanelLeftIcon, on: sidebarOpen, toggle: onToggleSidebar, kbd: SHORTCUT_LABELS.toggleSidebar() },
    // The editor or the PDF always stays visible.
    { id: 'editor', label: t('workspace.layout.editor'), icon: FileCode2Icon, on: editorVisible, toggle: toggleEditor, disabled: editorVisible && !pdfVisible },
    { id: 'pdf', label: t('workspace.layout.pdf'), icon: FileTextIcon, on: pdfVisible, toggle: togglePdf, disabled: pdfVisible && !editorVisible },
    { id: 'panel', label: t('workspace.layout.panel'), icon: PanelBottomIcon, on: panelVisible, toggle: togglePanel, kbd: SHORTCUT_LABELS.togglePanel() },
  ];

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={t('workspace.layout.label', { name: presetName ?? t('workspace.layout.custom') })}
        className="flex h-8 items-center gap-1 px-1.5 text-muted-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.96] data-[state=open]:bg-muted data-[state=open]:text-foreground"
      >
        <TriggerIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        <ChevronDownIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={cn(MENU_SURFACE, 'origin-(--radix-dropdown-menu-content-transform-origin)')}>
          <DropdownMenu.Label className="px-2 pt-1.5 pb-1 text-[11.5px] text-muted-foreground">{t('workspace.layout.show')}</DropdownMenu.Label>
          {panes.map((p) => (
            <DropdownMenu.CheckboxItem
              key={p.id}
              checked={p.on}
              disabled={p.disabled}
              // Keep the menu open: panes are usually adjusted in a row.
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={p.toggle}
              className={ITEM}
            >
              <p.icon aria-hidden strokeWidth={STROKE} className="text-muted-foreground" />
              <span className="flex-1">{p.label}</span>
              <span className="grid w-4 place-items-center">
                <DropdownMenu.ItemIndicator>
                  <CheckIcon aria-hidden strokeWidth={1.75} />
                </DropdownMenu.ItemIndicator>
              </span>
              <span className="w-8 text-right text-[11px] text-muted-foreground">{p.kbd}</span>
            </DropdownMenu.CheckboxItem>
          ))}
          <DropdownMenu.Separator className="-mx-1 my-1 h-px bg-border" />
          <p className="px-2 pt-0.5 pb-1.5 text-[11.5px] text-muted-foreground">
            {presetName ? t('workspace.layout.mode', { name: presetName }) : t('workspace.layout.customLayout')} · {t('workspace.layout.presetsHint')}
          </p>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
