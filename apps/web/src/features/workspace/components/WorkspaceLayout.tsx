import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Splitter } from '@/components/app/Splitter';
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
 * Explorer | Editor | PDF with a bottom panel under editor+PDF
 * (UX brief §2). Sizes live in the layout store (persisted). All panes
 * stay mounted when hidden so editor state and PDF position survive.
 */
export function WorkspaceLayout({ rail, sidebar, editor, pdf, panel, compact, sidebarOpen }: WorkspaceLayoutProps) {
  const { t } = useTranslation();
  const splitRef = useRef<HTMLDivElement>(null);
  const splitWidth = useElementSize(splitRef).width;

  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth);
  const panelVisible = useLayoutStore((s) => s.panelVisible);
  const panelHeight = useLayoutStore((s) => s.panelHeight);
  const setPanelHeight = useLayoutStore((s) => s.setPanelHeight);
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const editorShare = useLayoutStore((s) => s.editorShare);
  const setEditorShare = useLayoutStore((s) => s.setEditorShare);
  const compactView = useLayoutStore((s) => s.compactView);

  const split = pdfVisible && !compact;
  const minShare = splitWidth > 0 ? Math.min(0.5, LAYOUT.PANE_MIN / splitWidth) : 0.1;
  const share = Math.min(Math.max(editorShare, minShare), 1 - minShare);
  const showEditor = !pdfVisible || !compact || compactView === COMPACT_VIEWS.EDITOR;
  const showPdf = pdfVisible && (!compact || compactView === COMPACT_VIEWS.PDF);

  return (
    <div className="relative flex min-h-0 flex-1">
      {rail}
      {sidebarOpen && (
        <>
          <aside
            id="workspace-sidebar"
            style={{ width: sidebarWidth }}
            className={cn(
              'flex min-h-0 shrink-0 flex-col bg-surface',
              compact && 'absolute top-0 bottom-0 left-11 z-20 border-r border-border',
            )}
          >
            {sidebar}
          </aside>
          {!compact && (
            <Splitter
              orientation="vertical"
              label={t('workspace.resize.sidebar')}
              value={sidebarWidth}
              min={LAYOUT.SIDEBAR.MIN}
              max={LAYOUT.SIDEBAR.MAX}
              defaultValue={LAYOUT.SIDEBAR.DEFAULT}
              onDrag={(start, delta) => start + delta}
              onChange={setSidebarWidth}
            />
          )}
        </>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div ref={splitRef} className="flex min-h-0 flex-1">
          <div
            className={cn('min-w-0', showEditor ? 'flex flex-col' : 'hidden')}
            style={split ? { flexBasis: `${share * 100}%`, flexGrow: 0, flexShrink: 0 } : { flex: 1 }}
          >
            {editor}
          </div>
          {split && (
            <Splitter
              orientation="vertical"
              label={t('workspace.resize.editorPdf')}
              value={Math.round(share * splitWidth)}
              min={LAYOUT.PANE_MIN}
              max={Math.max(LAYOUT.PANE_MIN, splitWidth - LAYOUT.PANE_MIN)}
              defaultValue={Math.round(splitWidth / 2)}
              step={24}
              onDrag={(start, delta) => start + delta}
              onChange={(px) => splitWidth > 0 && setEditorShare(px / splitWidth)}
            />
          )}
          <div className={cn('min-w-0 flex-1', showPdf ? 'flex flex-col' : 'hidden')}>{pdf}</div>
        </div>
        {panelVisible && (
          <>
            <Splitter
              orientation="horizontal"
              label={t('workspace.resize.panel')}
              value={panelHeight}
              min={LAYOUT.PANEL.MIN}
              max={LAYOUT.PANEL.MAX}
              defaultValue={LAYOUT.PANEL.DEFAULT}
              // Dragging up grows the panel.
              onDrag={(start, delta) => start - delta}
              onChange={setPanelHeight}
            />
            <div style={{ height: panelHeight }} className="flex min-h-0 shrink-0 flex-col">
              {panel}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
