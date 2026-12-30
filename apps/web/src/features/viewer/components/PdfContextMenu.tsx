import { CopyIcon, DownloadIcon, FileCode2Icon, MinusIcon, MoveHorizontalIcon, PanelLeftIcon, PlusIcon, SearchIcon, type LucideIcon } from 'lucide-react';
import { ContextMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { PDF_SHORTCUT_LABELS } from '../lib/shortcuts';

export interface PdfContextMenuProps {
  /** The element that opens the menu on right click (receives the trigger props). */
  children: React.ReactElement;
  /** Inverse SyncTeX is available at the clicked point; undefined in a PDF without sources. */
  canGoToSource: boolean | undefined;
  /** There was a text selection when the menu opened. */
  hasSelection: boolean;
  thumbnailsOpen: boolean;
  hasDownload: boolean;
  onGoToSource: () => void;
  onCopy: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitWidth: () => void;
  onToggleThumbnails: () => void;
  onSearch: () => void;
  onDownload: () => void;
}

const surface =
  'z-50 min-w-60 border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-[0_8px_24px_rgb(0_0_0/0.08),0_2px_6px_rgb(0_0_0/0.04)]';
const pop =
  'origin-(--radix-context-menu-content-transform-origin) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.96] duration-150 motion-reduce:animate-none';
const item =
  'flex h-8 cursor-default items-center gap-2 px-2 outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted [&_svg]:size-4 [&_svg]:shrink-0';

function Item({ icon: Icon, label, hint, disabled, onSelect }: { icon: LucideIcon; label: string; hint?: string; disabled?: boolean; onSelect: () => void }) {
  return (
    <ContextMenu.Item className={item} disabled={disabled} onSelect={onSelect}>
      <Icon aria-hidden strokeWidth={1.5} />
      <span className="flex-1">{label}</span>
      {hint && <span className="text-[11px] text-muted-foreground tabular-nums">{hint}</span>}
    </ContextMenu.Item>
  );
}

/** Right-click menu of the PDF pages: source jump, copy, zoom, thumbnails, search, download. */
export function PdfContextMenu(props: PdfContextMenuProps) {
  const { t } = useTranslation();
  const separator = <ContextMenu.Separator className="-mx-1 my-1 h-px bg-border" />;
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{props.children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={cn(surface, pop)}>
          {props.canGoToSource !== undefined && <Item icon={FileCode2Icon} label={t('editor.pdf.goToSource')} disabled={!props.canGoToSource} onSelect={props.onGoToSource} />}
          <Item icon={CopyIcon} label={t('editor.pdf.copyText')} disabled={!props.hasSelection} onSelect={props.onCopy} />
          {separator}
          <Item icon={PlusIcon} label={t('editor.pdf.zoomIn')} hint={PDF_SHORTCUT_LABELS.zoomIn()} onSelect={props.onZoomIn} />
          <Item icon={MinusIcon} label={t('editor.pdf.zoomOut')} hint={PDF_SHORTCUT_LABELS.zoomOut()} onSelect={props.onZoomOut} />
          <Item icon={MoveHorizontalIcon} label={t('editor.pdf.fitWidth')} hint={PDF_SHORTCUT_LABELS.fitWidth()} onSelect={props.onFitWidth} />
          {separator}
          <Item
            icon={PanelLeftIcon}
            label={props.thumbnailsOpen ? t('editor.pdf.hideThumbnails') : t('editor.pdf.showThumbnails')}
            onSelect={props.onToggleThumbnails}
          />
          <Item icon={SearchIcon} label={t('editor.pdf.search')} hint={PDF_SHORTCUT_LABELS.search()} onSelect={props.onSearch} />
          <Item icon={DownloadIcon} label={t('editor.pdf.download')} disabled={!props.hasDownload} onSelect={props.onDownload} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
