import {
  BoldIcon,
  ChevronDownIcon,
  CodeIcon,
  DollarSignIcon,
  EllipsisIcon,
  HighlighterIcon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListTreeIcon,
  ListOrderedIcon,
  PercentIcon,
  QuoteIcon,
  Redo2Icon,
  SigmaIcon,
  SquareCheckIcon,
  SuperscriptIcon,
  TableIcon,
  TagIcon,
  Undo2Icon,
  type LucideIcon,
} from 'lucide-react';
import type { EditorView } from '@codemirror/view';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { cn } from '@/lib/utils';
import { useEditorSessionInstance } from '../editor-context';
import { editCommands } from '../lib/edit-commands';
import { EditorBreadcrumb } from './EditorBreadcrumb';

export interface EditorTools {
  /** A writable .tex document is active. */
  canEdit: boolean;
  onEquation: () => void;
  onTable: () => void;
  /** Opens the citations panel (project bibliography). */
  onCite: () => void;
  /** Shows/hides the Outline side panel from the breadcrumb bar. */
  outline?: { open: boolean; toggle: () => void };
}

const STROKE = 1.5;
const SLOT = 32;
const GAP = 11;
/** Width kept for the breadcrumb before formatting groups move into "⋯". */
const BREADCRUMB_MIN = 200;
const iconButton =
  'relative grid size-8 shrink-0 place-items-center text-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40 data-[state=open]:bg-muted';

interface Tool {
  id: string;
  icon: LucideIcon;
  run: (view: EditorView) => void;
}

/** Formatting groups, in toolbar order; whole groups move into "⋯" when the editor is narrow. */
const GROUPS: Tool[][] = [
  [
    { id: 'bold', icon: BoldIcon, run: (v) => editCommands.wrap(v, '\\textbf{') },
    { id: 'italic', icon: ItalicIcon, run: (v) => editCommands.wrap(v, '\\textit{') },
    { id: 'emph', icon: HighlighterIcon, run: (v) => editCommands.wrap(v, '\\emph{') },
    { id: 'mono', icon: CodeIcon, run: (v) => editCommands.wrap(v, '\\texttt{') },
  ],
  [
    { id: 'itemize', icon: ListIcon, run: (v) => editCommands.block(v, '\\begin{itemize}\n  \\item §\n\\end{itemize}') },
    { id: 'enumerate', icon: ListOrderedIcon, run: (v) => editCommands.block(v, '\\begin{enumerate}\n  \\item §\n\\end{enumerate}') },
    { id: 'footnote', icon: SuperscriptIcon, run: (v) => editCommands.wrap(v, '\\footnote{') },
  ],
  [
    { id: 'labelTag', icon: TagIcon, run: (v) => editCommands.wrap(v, '\\label{') },
    { id: 'ref', icon: LinkIcon, run: (v) => editCommands.wrap(v, '\\ref{') },
  ],
  [
    { id: 'todo', icon: SquareCheckIcon, run: (v) => editCommands.wrap(v, '\\todo{') },
    { id: 'comment', icon: PercentIcon, run: (v) => editCommands.toggleComment(v) },
  ],
];

/**
 * Editor bar (Estructura): Outline toggle and the cursor's breadcrumb on the left, tools on the
 * right. Undo/redo, Insert and Cite stay; formatting groups that do not fit next to the breadcrumb
 * go behind "⋯" (never wraps, never covers the PDF).
 */
export function EditorToolbar({ tools }: { tools: EditorTools }) {
  const { t } = useTranslation();
  const session = useEditorSessionInstance();
  const ref = useRef<HTMLDivElement>(null);
  const insertRequested = useRef(false);
  const [width, setWidth] = useState(1000);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const withView = (fn: (view: EditorView) => void) => () => {
    const view = session.getView();
    if (view) fn(view);
  };
  const label = (id: string) => t(`workspace.editorToolbar.${id}` as 'workspace.editorToolbar.bold');

  // Fixed: undo, redo, Insert (~96px), Cite; reserve the overflow button.
  let budget = width - BREADCRUMB_MIN - (tools.outline ? SLOT : 0) - SLOT * 2 - 96 - SLOT - SLOT - GAP * 2 - 8;
  const visible: Tool[][] = [];
  const hidden: Tool[] = [];
  for (const group of GROUPS) {
    const cost = GAP + group.length * SLOT;
    if (hidden.length === 0 && cost <= budget) {
      visible.push(group);
      budget -= cost;
    } else hidden.push(...group);
  }
  const disabled = !tools.canEdit;

  const button = (tool: Tool) => (
    <Tooltip key={tool.id}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label(tool.id)} disabled={disabled} onClick={withView(tool.run)} className={iconButton}>
          <tool.icon aria-hidden strokeWidth={STROKE} className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label(tool.id)}</TooltipContent>
    </Tooltip>
  );
  const divider = <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;

  return (
    <div ref={ref} className="flex h-10 shrink-0 items-center gap-1 overflow-hidden border-b border-border bg-background px-2">
      {tools.outline && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label={label('outline')} aria-pressed={tools.outline.open} onClick={tools.outline.toggle} className={cn(iconButton, 'aria-pressed:bg-muted')}>
              <ListTreeIcon aria-hidden strokeWidth={STROKE} className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{label('outline')}</TooltipContent>
        </Tooltip>
      )}
      <EditorBreadcrumb />
      <div role="toolbar" aria-label={t('workspace.editorToolbar.label')} className="flex shrink-0 items-center gap-0.5">
      {button({ id: 'undo', icon: Undo2Icon, run: editCommands.undo })}
      {button({ id: 'redo', icon: Redo2Icon, run: editCommands.redo })}
      {divider}
      <DropdownMenu>
        <DropdownMenuTrigger disabled={disabled} className={cn(iconButton, 'flex w-auto gap-1 px-2 text-[13px]')}>
          <SigmaIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('workspace.toolbar.insert')}
          <ChevronDownIcon aria-hidden strokeWidth={STROKE} className="size-3.5 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-60"
          onCloseAutoFocus={(event) => {
            // A builder dialog takes focus itself; the menu must not hand it back to its trigger.
            if (!insertRequested.current) return;
            insertRequested.current = false;
            event.preventDefault();
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              insertRequested.current = true;
              tools.onEquation();
            }}
          >
            <SigmaIcon />
            {t('workspace.toolbar.equation')}
            <DropdownMenuShortcut>{SHORTCUT_LABELS.insertEquation()}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              insertRequested.current = true;
              tools.onTable();
            }}
          >
            <TableIcon />
            {t('workspace.toolbar.table')}
            <DropdownMenuShortcut>{SHORTCUT_LABELS.insertTable()}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={withView((v) => editCommands.wrap(v, '$', '$'))}>
            <DollarSignIcon />
            {label('inlineMath')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={withView((v) => editCommands.block(v, '\\begin{figure}[ht]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{§}\n  \\caption{}\n  \\label{fig:}\n\\end{figure}'))}
          >
            <ImageIcon />
            {label('figure')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label={label('cite')} disabled={disabled} onClick={tools.onCite} className={iconButton}>
            <QuoteIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{label('cite')}</TooltipContent>
      </Tooltip>
      {visible.map((group, i) => (
        <span key={i} className="flex items-center gap-0.5">
          {divider}
          {group.map(button)}
        </span>
      ))}
      {hidden.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger disabled={disabled} aria-label={t('workspace.editorToolbar.more', { count: hidden.length })} className={iconButton}>
            <EllipsisIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {hidden.map((tool) => (
              <DropdownMenuItem key={tool.id} onSelect={withView(tool.run)}>
                <tool.icon />
                {label(tool.id)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      </div>
    </div>
  );
}
