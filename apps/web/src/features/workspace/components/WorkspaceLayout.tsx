import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PANEL_MOTION, Resizer } from '@/components/app/Resizer';
import { useElementSize } from '@/lib/use-element-size';
import { cn } from '@/lib/utils';
import { COMPACT_VIEWS, LAYOUT, useLayoutStore } from '@/stores/layout-store';

/** Below this body width (excluding rail) editor and PDF cannot both keep 320 px + sidebar. */
export const COMPACT_BREAKPOINT = LAYOUT.SIDEBAR.MIN + LAYOUT.PANE_MIN * 2 + 1;

export interface WorkspaceLayoutProps {
  rail: React.ReactNode;
  sidebar: React.ReactNode;
  editor: React.ReactNode;
  pdf: React.ReactNode;
  panel: React.ReactNode;
  /** Narrow window: sidebar overlays, editor/PDF toggle instead of split. */
  compact: boolean;
  sidebarOpen: boolean;
}

/**
 * Rail | Sidebar | Editor | PDF, with the bottom panel under editor+PDF (UX brief §2). Sizes live
 * in the layout store (persisted). Every pane stays mounted, so editor state and PDF position
 * survive, and every size change animates (open, close, snap, reset, keys) except the drag itself,
 * which tracks the pointer 1:1.
 */
export function WorkspaceLayout({ rail, sidebar, editor, pdf, panel, compact, sidebarOpen }: WorkspaceLayoutProps) {
  const { t } = useTranslation();
  const splitRef = useRef<HTMLDivElement>(null);
  const splitWidth = useElementSize(splitRef).width;
  const [dragging, setDragging] = useState(false);

  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const panelVisible = useLayoutStore((s) => s.panelVisible);
  const panelHeight = useLayoutStore((s) => s.panelHeight);
  const setPanelHeight = useLayoutStore((s) => s.setPanelHeight);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const editorVisible = useLayoutStore((s) => s.editorVisible);
  const editorShare = useLayoutStore((s) => s.editorShare);
  const setEditorShare = useLayoutStore((s) => s.setEditorShare);
  const compactView = useLayoutStore((s) => s.compactView);

  const split = pdfVisible && editorVisible && !compact;
  const minShare = splitWidth > 0 ? Math.min(0.5, LAYOUT.PANE_MIN / splitWidth) : 0.1;
  const share = Math.min(Math.max(editorShare, minShare), 1 - minShare);
  const showEditor = compact ? !pdfVisible || compactView === COMPACT_VIEWS.EDITOR : editorVisible || !pdfVisible;
  const showPdf = pdfVisible && (compact ? compactView === COMPACT_VIEWS.PDF : true);
  const editorBasis = !showEditor ? '0%' : split ? `${share * 100}%` : '100%';
  const motion = (property: string) => cn(property, PANEL_MOTION, dragging && 'transition-none');

  return (
    <div className="relative flex min-h-0 flex-1">
      {rail}
      {compact ? (
        sidebarOpen && (
          <aside id="workspace-sidebar" style={{ width: sidebarWidth }} className="absolute top-0 bottom-0 left-11 z-20 flex min-h-0 flex-col border-r border-border bg-surface">
            {sidebar}
          </aside>
        )
      ) : (
        <>
          <aside
            id="workspace-sidebar"
            inert={!sidebarOpen}
            aria-hidden={!sidebarOpen || undefined}
            style={{ width: sidebarOpen ? sidebarWidth : 0 }}
            className={cn('flex min-h-0 shrink-0 flex-col overflow-hidden bg-surface', motion('transition-[width]'))}
          >
            {/* Fixed inner width: the content never reflows while the pane animates. */}
            <div className="flex min-h-0 flex-1 flex-col" style={{ width: sidebarWidth }}>
              {sidebar}
            </div>
          </aside>
          {sidebarOpen && (
            <Resizer
              orientation="vertical"
              label={t('workspace.resize.sidebar')}
              value={sidebarWidth}
              min={LAYOUT.SIDEBAR.MIN}
              max={LAYOUT.SIDEBAR.MAX}
              defaultValue={LAYOUT.SIDEBAR.DEFAULT}
              onChange={setSidebarWidth}
              onDraggingChange={setDragging}
              collapseAt={LAYOUT.SIDEBAR.MIN - 60}
              onCollapse={toggleSidebar}
            />
          )}
        </>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div ref={splitRef} className="flex min-h-0 flex-1">
          <div inert={!showEditor} className={cn('flex min-w-0 shrink-0 grow-0 flex-col overflow-hidden', motion('transition-[flex-basis]'))} style={{ flexBasis: editorBasis }}>
            {editor}
          </div>
          {split && (
            <Resizer
              orientation="vertical"
              label={t('workspace.resize.editorPdf')}
              value={Math.round(share * splitWidth)}
              min={LAYOUT.PANE_MIN}
              max={Math.max(LAYOUT.PANE_MIN, splitWidth - LAYOUT.PANE_MIN)}
              defaultValue={Math.round(splitWidth / 2)}
              step={24}
              snaps={[splitWidth / 3, splitWidth / 2, (splitWidth * 2) / 3].map(Math.round)}
              onChange={(px) => splitWidth > 0 && setEditorShare(px / splitWidth)}
              onDraggingChange={setDragging}
            />
          )}
          <div inert={!showPdf} className={cn('flex min-w-0 flex-1 flex-col overflow-hidden', !showPdf && 'invisible')}>
            {pdf}
          </div>
        </div>
        {panelVisible && (
          <Resizer
            orientation="horizontal"
            label={t('workspace.resize.panel')}
            value={panelHeight}
            min={LAYOUT.PANEL.MIN}
            max={LAYOUT.PANEL.MAX}
            sign={-1}
            defaultValue={LAYOUT.PANEL.DEFAULT}
            onChange={setPanelHeight}
            onDraggingChange={setDragging}
            collapseAt={LAYOUT.PANEL.MIN - 40}
            onCollapse={togglePanel}
          />
        )}
        <div
          inert={!panelVisible}
          aria-hidden={!panelVisible || undefined}
          style={{ height: panelVisible ? panelHeight : 0 }}
          className={cn('flex min-h-0 shrink-0 flex-col overflow-hidden', motion('transition-[height]'))}
        >
          <div className="flex min-h-0 flex-col" style={{ height: panelHeight }}>
            {panel}
          </div>
        </div>
      </div>
    </div>
  );
}
