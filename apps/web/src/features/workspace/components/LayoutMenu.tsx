import { ChevronDownIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Kbd } from '@/components/ui/kbd';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { LAYOUT_PRESETS, useLayoutStore, type LayoutPreset } from '@/stores/layout-store';
import { SHORTCUT_LABELS } from '../shortcuts';

interface Panes {
  sidebarVisible: boolean;
  editorVisible: boolean;
  pdfVisible: boolean;
  panelVisible: boolean;
}

/** Miniature of a layout: sidebar | editor | PDF over an optional bottom panel. */
export function PanesGlyph({ panes, className }: { panes: Panes; className?: string }) {
  return (
    <span aria-hidden className={cn('flex h-4 w-6 shrink-0 flex-col border-[1.5px] border-current', className)}>
      <span className="flex min-h-0 flex-1">
        {panes.sidebarVisible && <span className="w-[22%] border-r border-current bg-current/25" />}
        {panes.editorVisible && <span className="flex-1 border-current not-last:border-r" />}
        {panes.pdfVisible && <span className="flex-1 bg-current/45" />}
      </span>
      {panes.panelVisible && <span className="h-[30%] border-t border-current bg-current/25" />}
    </span>
  );
}

const PRESET_IDS = Object.keys(LAYOUT_PRESETS) as LayoutPreset[];
const same = (a: Panes, b: Panes) => a.sidebarVisible === b.sidebarVisible && a.editorVisible === b.editorVisible && a.pdfVisible === b.pdfVisible && a.panelVisible === b.panelVisible;

/**
 * The single home for layout configuration: presets (⌃1–⌃4) and one switch per pane. Panes animate
 * open/closed (WorkspaceLayout), so switching a preset reads as one spatial change.
 */
export function LayoutMenu({ sidebarOpen, onToggleSidebar }: { sidebarOpen: boolean; onToggleSidebar: () => void }) {
  const { t } = useTranslation();
  const editorVisible = useLayoutStore((s) => s.editorVisible);
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const panelVisible = useLayoutStore((s) => s.panelVisible);
  const applyPreset = useLayoutStore((s) => s.applyPreset);
  const toggleEditor = useLayoutStore((s) => s.toggleEditor);
  const togglePdf = useLayoutStore((s) => s.togglePdf);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const panes: Panes = { sidebarVisible: sidebarOpen, editorVisible, pdfVisible, panelVisible };
  const current = PRESET_IDS.find((id) => same(LAYOUT_PRESETS[id], panes));

  const switches = [
    { id: 'sidebar', label: t('workspace.layout.sidebar'), on: sidebarOpen, toggle: onToggleSidebar, kbd: SHORTCUT_LABELS.toggleSidebar() },
    { id: 'editor', label: t('workspace.layout.editor'), on: editorVisible, toggle: toggleEditor, disabled: !pdfVisible && editorVisible },
    { id: 'pdf', label: t('workspace.layout.pdf'), on: pdfVisible, toggle: togglePdf, disabled: pdfVisible && !editorVisible },
    { id: 'panel', label: t('workspace.layout.panel'), on: panelVisible, toggle: togglePanel, kbd: SHORTCUT_LABELS.togglePanel() },
  ];

  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={t('workspace.layout.label', { name: current ? t(`workspace.layout.presets.${current}`) : t('workspace.layout.custom') })}
        className="flex h-8 items-center gap-1.5 px-2 text-muted-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.96] data-[state=open]:bg-muted data-[state=open]:text-foreground"
      >
        <PanesGlyph panes={panes} />
        <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 w-80 origin-(--radix-popover-content-transform-origin) border border-border bg-popover p-3 text-[13px] text-popover-foreground shadow-[0_8px_24px_rgb(0_0_0/0.08),0_2px_6px_rgb(0_0_0/0.04)] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.96] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.96]"
        >
          <p className="mb-2 text-[12px] text-muted-foreground">{t('workspace.layout.title')}</p>
          <div role="radiogroup" aria-label={t('workspace.layout.title')} className="grid grid-cols-4 gap-2">
            {PRESET_IDS.map((id, i) => {
              const on = current === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => applyPreset(id)}
                  className={cn('flex flex-col items-center gap-1.5 border border-border p-2 outline-none transition-transform duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.96]', on && 'border-foreground')}
                >
                  <PanesGlyph panes={LAYOUT_PRESETS[id]} className={cn('h-7 w-full', on ? 'text-foreground' : 'text-muted-foreground')} />
                  <span className="text-[12px]">{t(`workspace.layout.presets.${id}`)}</span>
                  <span className="text-[10px] text-muted-foreground">⌃{i + 1}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-3 flex flex-col gap-2.5 border-t border-border pt-3">
            {switches.map((s) => (
              <label key={s.id} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  {s.label}
                  {s.kbd && <Kbd>{s.kbd}</Kbd>}
                </span>
                <Switch checked={s.on} disabled={s.disabled} onCheckedChange={s.toggle} />
              </label>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
