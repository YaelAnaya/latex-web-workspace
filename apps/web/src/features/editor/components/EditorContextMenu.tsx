import type { EditorView } from '@codemirror/view';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  BoldIcon,
  BookOpenIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClipboardPasteIcon,
  CodeIcon,
  CopyIcon,
  CopyPlusIcon,
  CornerDownLeftIcon,
  CrosshairIcon,
  DollarSignIcon,
  HighlighterIcon,
  ImageIcon,
  InfoIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  PercentIcon,
  QuoteIcon,
  ScissorsIcon,
  SigmaIcon,
  SquareCheckIcon,
  SuperscriptIcon,
  TableIcon,
  TagIcon,
  Trash2Icon,
  type LucideIcon,
} from 'lucide-react';
import { ContextMenu } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { useEditorSessionInstance } from '../editor-context';
import { showCommandDocs } from '../lib/command-docs/cursor-docs';
import { stepProblem } from '../lib/diagnostic-gutter';
import { editCommands } from '../lib/edit-commands';
import { lineCommands } from '../lib/editing-keymap';
import type { EditorTools } from './EditorToolbar';

const STROKE = 1.5;
const surface =
  'z-50 min-w-56 origin-(--radix-context-menu-content-transform-origin) border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-[0_8px_24px_rgb(0_0_0/0.08),0_2px_6px_rgb(0_0_0/0.04)] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.96]';
const item =
  'relative flex h-8 cursor-default items-center gap-2 px-2 outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-muted data-[state=open]:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';

function Item({ icon: Icon, children, kbd, onSelect, disabled }: { icon: LucideIcon; children: ReactNode; kbd?: string; onSelect: () => void; disabled?: boolean }) {
  return (
    <ContextMenu.Item className={item} onSelect={onSelect} disabled={disabled}>
      <Icon aria-hidden strokeWidth={STROKE} />
      <span className="flex-1">{children}</span>
      {kbd && <span className="text-[11px] text-muted-foreground">{kbd}</span>}
    </ContextMenu.Item>
  );
}

function Sub({ icon: Icon, label, children, disabled }: { icon: LucideIcon; label: string; children: ReactNode; disabled?: boolean }) {
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className={item} disabled={disabled}>
        <Icon aria-hidden strokeWidth={STROKE} />
        <span className="flex-1">{label}</span>
        <ChevronRightIcon aria-hidden strokeWidth={STROKE} />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent sideOffset={4} className={surface}>
          {children}
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  );
}

const separator = <ContextMenu.Separator className="-mx-1 my-1 h-px bg-border" />;

/**
 * Right-click menu of the code editor (Línea): clipboard, format, insert, cite, LSP navigation,
 * SyncTeX and review. Editing items are disabled while the document is read-only.
 */
export function EditorContextMenu({ tools, onForwardSync, children }: { tools: EditorTools; onForwardSync: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const session = useEditorSessionInstance();
  const [hasSelection, setHasSelection] = useState(false);
  const run = (fn: (view: EditorView) => void) => () => {
    const view = session.getView();
    if (view) fn(view);
  };
  const tl = (id: string) => t(`editor.formatBar.${id}` as 'editor.formatBar.bold');
  const cm = (id: string) => t(`editor.contextMenu.${id}` as 'editor.contextMenu.cut');
  const ro = !tools.canEdit;

  return (
    <ContextMenu.Root
      onOpenChange={(open) => {
        if (!open) return;
        const view = session.getView();
        setHasSelection(!!view && !view.state.selection.main.empty);
      }}
    >
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={surface}>
          <Item icon={ScissorsIcon} kbd="⌘X" disabled={ro || !hasSelection} onSelect={run((v) => {
            void navigator.clipboard?.writeText(editCommands.selectedText(v));
            editCommands.insert(v, '', 0);
          })}>
            {cm('cut')}
          </Item>
          <Item icon={CopyIcon} kbd="⌘C" disabled={!hasSelection} onSelect={run((v) => void navigator.clipboard?.writeText(editCommands.selectedText(v)))}>
            {cm('copy')}
          </Item>
          <Item
            icon={ClipboardPasteIcon}
            kbd="⌘V"
            disabled={ro}
            onSelect={run((v) => {
              void navigator.clipboard?.readText().then((text) => text && editCommands.insert(v, text));
            })}
          >
            {cm('paste')}
          </Item>
          {separator}
          <Sub icon={ListIcon} label={cm('line')} disabled={ro}>
            <Item icon={Trash2Icon} kbd={SHORTCUT_LABELS.deleteLine()} onSelect={run(lineCommands.delete)}>{t('shortcuts.deleteLine')}</Item>
            <Item icon={CopyPlusIcon} kbd={SHORTCUT_LABELS.duplicateLine()} onSelect={run(lineCommands.duplicate)}>{t('shortcuts.duplicateLine')}</Item>
            <Item icon={ArrowUpIcon} kbd={SHORTCUT_LABELS.moveLineUp()} onSelect={run(lineCommands.moveUp)}>{t('shortcuts.moveLineUp')}</Item>
            <Item icon={ArrowDownIcon} kbd={SHORTCUT_LABELS.moveLineDown()} onSelect={run(lineCommands.moveDown)}>{t('shortcuts.moveLineDown')}</Item>
            <Item icon={CornerDownLeftIcon} kbd={SHORTCUT_LABELS.insertLineBelow()} onSelect={run(lineCommands.insertBelow)}>{t('shortcuts.insertLineBelow')}</Item>
          </Sub>
          <Sub icon={BoldIcon} label={cm('format')} disabled={ro}>
            <Item icon={BoldIcon} kbd={SHORTCUT_LABELS.bold()} onSelect={run((v) => editCommands.wrap(v, '\\textbf{'))}>{tl('bold')}</Item>
            <Item icon={ItalicIcon} kbd={SHORTCUT_LABELS.italic()} onSelect={run((v) => editCommands.wrap(v, '\\textit{'))}>{tl('italic')}</Item>
            <Item icon={HighlighterIcon} onSelect={run((v) => editCommands.wrap(v, '\\emph{'))}>{tl('emph')}</Item>
            <Item icon={CodeIcon} onSelect={run((v) => editCommands.wrap(v, '\\texttt{'))}>{tl('mono')}</Item>
          </Sub>
          <Sub icon={SigmaIcon} label={t('editor.toolbar.insert')} disabled={ro}>
            <Item icon={SigmaIcon} kbd={SHORTCUT_LABELS.insertEquation()} onSelect={tools.onEquation}>{t('editor.toolbar.equation')}</Item>
            <Item icon={TableIcon} kbd={SHORTCUT_LABELS.insertTable()} onSelect={tools.onTable}>{t('editor.toolbar.table')}</Item>
            <Item icon={DollarSignIcon} kbd={SHORTCUT_LABELS.inlineMath()} onSelect={run((v) => editCommands.wrap(v, '$', '$'))}>{tl('inlineMath')}</Item>
            <Item icon={ImageIcon} onSelect={run((v) => editCommands.block(v, '\\begin{figure}[ht]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{§}\n  \\caption{}\n  \\label{fig:}\n\\end{figure}'))}>
              {tl('figure')}
            </Item>
            <Item icon={SuperscriptIcon} onSelect={run((v) => editCommands.wrap(v, '\\footnote{'))}>{tl('footnote')}</Item>
            <Item icon={TagIcon} onSelect={run((v) => editCommands.wrap(v, '\\label{'))}>{tl('labelTag')}</Item>
          </Sub>
          <Item icon={QuoteIcon} disabled={ro} onSelect={tools.onCite}>
            {cm('cite')}
          </Item>
          <Item icon={LinkIcon} disabled={ro} onSelect={run((v) => editCommands.wrap(v, '\\ref{'))}>
            {tl('ref')}
          </Item>
          {separator}
          <Item icon={InfoIcon} kbd={SHORTCUT_LABELS.commandDocs()} onSelect={run((v) => {
            v.focus();
            showCommandDocs(v);
          })}>
            {t('editor.commandDocs.show')}
          </Item>
          <Item icon={ArrowUpRightIcon} kbd={SHORTCUT_LABELS.definition()} onSelect={run((v) => editCommands.runKey(v, 'F12'))}>
            {cm('definition')}
          </Item>
          <Item icon={BookOpenIcon} kbd={SHORTCUT_LABELS.references()} onSelect={run((v) => editCommands.runKey(v, 'F12', { shiftKey: true }))}>
            {cm('references')}
          </Item>
          <Item icon={CircleAlertIcon} kbd={SHORTCUT_LABELS.nextProblem()} onSelect={run((v) => stepProblem(v, 1))}>
            {cm('nextProblem')}
          </Item>
          <Item icon={CrosshairIcon} kbd={SHORTCUT_LABELS.forwardSync()} onSelect={onForwardSync}>
            {cm('showInPdf')}
          </Item>
          {separator}
          <Item icon={SquareCheckIcon} disabled={ro} onSelect={run((v) => editCommands.wrap(v, '\\todo{'))}>
            {cm('todo')}
          </Item>
          <Item icon={PercentIcon} kbd="⌘/" disabled={ro} onSelect={run(editCommands.toggleComment)}>
            {tl('comment')}
          </Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
