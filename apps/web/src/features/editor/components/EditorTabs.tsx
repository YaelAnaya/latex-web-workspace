import { HistoryIcon, XIcon } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useEditorSessionInstance, useEditorTabs } from '../editor-context';

/**
 * Horizontal, scrollable tablist (WAI-ARIA tabs with roving tabindex:
 * Left/Right/Home/End move focus+activation, Delete closes clean tabs).
 */
export function EditorTabs({
  onRequestClose,
  recoveryPending = [],
}: {
  onRequestClose: (path: string) => void;
  /** Tabs whose drafts wait until another session's draft for the file is resolved (FR-12). */
  recoveryPending?: readonly string[];
}) {
  const { t } = useTranslation();
  const session = useEditorSessionInstance();
  const { tabs, activePath } = useEditorTabs();
  const listRef = useRef<HTMLDivElement>(null);

  const focusTab = (index: number) => {
    const tab = tabs[(index + tabs.length) % tabs.length];
    if (!tab) return;
    session.activate(tab.path);
    listRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(tab.path)}"]`)?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent, index: number, path: string) => {
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        focusTab(index + 1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        focusTab(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusTab(0);
        break;
      case 'End':
        event.preventDefault();
        focusTab(tabs.length - 1);
        break;
      case 'Delete':
        event.preventDefault();
        onRequestClose(path);
        break;
    }
  };

  if (tabs.length === 0) return null;

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={t('workspace.editor.tabsLabel')}
      className="flex h-10 shrink-0 items-stretch overflow-x-auto border-b border-border bg-surface no-scrollbar"
    >
      {tabs.map((tab, index) => {
        const active = tab.path === activePath;
        return (
          <div
            key={tab.path}
            className={cn(
              'group relative flex max-w-56 shrink-0 items-center border-r border-border text-[13px]',
              active ? 'bg-background text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {active && <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-primary" />}
            <button
              type="button"
              role="tab"
              id={`editor-tab-${tab.path}`}
              data-path={tab.path}
              aria-selected={active}
              aria-controls="editor-tabpanel"
              tabIndex={active ? 0 : -1}
              title={tab.path}
              onClick={() => session.activate(tab.path)}
              onKeyDown={(e) => onKeyDown(e, index, tab.path)}
              className="flex h-full min-w-0 items-center gap-1.5 pr-1 pl-3 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <span className="truncate">{tab.name}</span>
              {recoveryPending.includes(tab.path) && (
                <span data-recovery-pending className="flex shrink-0 items-center text-warning" title={t('workspace.editor.recoveryPending')}>
                  <HistoryIcon aria-hidden className="size-3.5" />
                  <span className="sr-only">({t('workspace.editor.recoveryPending')})</span>
                </span>
              )}
              {tab.dirty && (
                <>
                  <span aria-hidden className="size-2 shrink-0 rounded-full bg-foreground/70" />
                  <span className="sr-only">({t('workspace.editor.dirty')})</span>
                </>
              )}
            </button>
            <button
              type="button"
              tabIndex={-1}
              // Mouse affordance only: a tablist may own only tabs (aria-required-children); keyboard users close with Delete.
              aria-hidden
              aria-label={t('workspace.editor.closeTab', { name: tab.name })}
              title={t('workspace.editor.closeTab', { name: tab.name })}
              onClick={() => onRequestClose(tab.path)}
              className={cn(
                'mr-1 grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground',
                !active && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
              )}
            >
              <XIcon className="size-3.5" aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
