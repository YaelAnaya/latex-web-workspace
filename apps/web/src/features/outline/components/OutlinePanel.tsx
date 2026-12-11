import { ChevronDownIcon, ChevronRightIcon, ListTreeIcon } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import type { EditorWorkspace } from '@/features/editor/lib/editor-workspace';
import type { LspSymbol } from '@/features/editor/lib/lsp-adapter';
import { symbolAtLine } from '../lib/symbols';
import { PanelHeader } from '@/features/projects/components/Explorer';
import { cn } from '@/lib/utils';
import { useSelectionStore } from '@/stores/selection-store';

const symbolKey = (s: LspSymbol) => `${s.selectionRange.start.line}:${s.selectionRange.start.character}:${s.name}`;

/**
 * Outline of the active document from TexLab `symbols` (FR-10), refreshed
 * (debounced) after edits. Tree semantics; the section containing the cursor
 * is highlighted; Enter/click reveals it in the editor.
 */
export function OutlinePanel({ workspace, lspAvailable }: { workspace: EditorWorkspace; lspAvailable: boolean }) {
  const { t } = useTranslation();
  const outline = useSyncExternalStore(workspace.outline.subscribe, workspace.outline.getSnapshot, workspace.outline.getSnapshot);
  const cursorLine = useSelectionStore((s) => (s.cursor ? s.cursor.line - 1 : -1));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const current = outline.symbols.length > 0 && cursorLine >= 0 ? symbolAtLine(outline.symbols, cursorLine) : null;

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const reveal = (symbol: LspSymbol) => {
    if (!outline.path) return;
    // Collapse to the start: TexLab's selectionRange of a section without a label is the whole section,
    // and selecting it would make the next keystroke replace the entire section.
    const start = symbol.selectionRange.start;
    void workspace.reveal({ path: outline.path, range: { start, end: start } });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"] > [data-outline-row]'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => items[Math.max(0, Math.min(items.length - 1, i))]?.focus();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focus(index + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focus(index - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focus(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focus(items.length - 1);
    }
  };

  const render = (symbols: readonly LspSymbol[], depth: number) =>
    symbols.map((symbol) => {
      const key = symbolKey(symbol);
      const hasChildren = symbol.children.length > 0;
      const open = !collapsed.has(key);
      const active = current === symbol;
      return (
        <li key={key} role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={active}>
          <div
            data-outline-row
            tabIndex={-1}
            onClick={() => reveal(symbol)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                reveal(symbol);
              } else if (e.key === 'ArrowRight' && hasChildren && !open) {
                e.preventDefault();
                toggle(key);
              } else if (e.key === 'ArrowLeft' && hasChildren && open) {
                e.preventDefault();
                toggle(key);
              }
            }}
            className={cn(
              'flex cursor-pointer items-center gap-1 py-0.5 pr-2 text-[13px] outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
              active && 'bg-muted font-medium',
            )}
            style={{ paddingLeft: 8 + 16 * depth }}
          >
            {hasChildren ? (
              <button
                type="button"
                tabIndex={-1}
                aria-hidden
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(key);
                }}
                className="grid size-4 place-items-center text-muted-foreground"
              >
                {open ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
              </button>
            ) : (
              <span className="size-4" aria-hidden />
            )}
            <span className="truncate">{symbol.name}</span>
            {symbol.detail && <span className="truncate text-[12px] text-muted-foreground">{symbol.detail}</span>}
          </div>
          {hasChildren && open && <ul role="group">{render(symbol.children, depth + 1)}</ul>}
        </li>
      );
    });

  const empty = (title: string, description: string) => (
    <Empty className="p-4">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ListTreeIcon />
        </EmptyMedia>
        <EmptyTitle className="text-[13px]">{title}</EmptyTitle>
        <EmptyDescription className="text-[12px]">{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );

  let body: React.ReactNode;
  if (!lspAvailable) body = empty(t('workspace.outline.empty'), t('docs.outline.lspUnavailable'));
  else if (!outline.path) body = empty(t('workspace.outline.empty'), t('docs.outline.noDocument'));
  else if (outline.status === 'loading' && outline.symbols.length === 0)
    body = (
      <div className="flex items-center gap-2 p-3 text-[13px] text-muted-foreground" role="status">
        <Spinner className="size-4" /> {t('docs.outline.loading')}
      </div>
    );
  else if (outline.symbols.length === 0) body = empty(t('workspace.outline.empty'), t('docs.outline.noSymbols'));
  else
    body = (
      <ul role="tree" aria-label={t('workspace.outline.title')} className="py-1" onKeyDown={onKeyDown} tabIndex={0} onFocus={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.querySelector<HTMLElement>('[data-outline-row]')?.focus();
      }}>
        {render(outline.symbols, 0)}
      </ul>
    );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('workspace.outline.title')} />
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </div>
  );
}
