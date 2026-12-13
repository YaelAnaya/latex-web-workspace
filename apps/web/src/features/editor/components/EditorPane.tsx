import { FileTextIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useEditorTabs } from '../editor-context';
import { CodeEditor } from './CodeEditor';
import { EditorContextMenu } from './EditorContextMenu';
import { EditorTabs } from './EditorTabs';
import { EditorToolbar, type EditorTools } from './EditorToolbar';

export function EditorPane({
  onRequestClose,
  recoveryPending,
  tools,
  onForwardSync,
}: {
  onRequestClose: (path: string) => void;
  recoveryPending?: readonly string[];
  /** Toolbar + context menu actions; without them the pane is a bare editor (tests). */
  tools?: EditorTools;
  onForwardSync?: () => void;
}) {
  const { t } = useTranslation();
  const { tabs, activePath } = useEditorTabs();
  const hasTabs = tabs.length > 0;

  return (
    <section aria-label={t('workspace.editor.tabsLabel')} className="flex h-full min-h-0 flex-col bg-background">
      <EditorTabs onRequestClose={onRequestClose} {...(recoveryPending ? { recoveryPending } : {})} />
      {tools && hasTabs && <EditorToolbar tools={tools} />}
      <div
        id="editor-tabpanel"
        role={hasTabs ? 'tabpanel' : undefined}
        aria-labelledby={activePath ? `editor-tab-${activePath}` : undefined}
        className="relative min-h-0 flex-1"
      >
        {/* Kept mounted so the view (and per-tab states) survive the empty state. */}
        {tools ? (
          <EditorContextMenu tools={tools} onForwardSync={onForwardSync ?? (() => undefined)}>
            <div className={hasTabs ? 'h-full' : 'hidden'}>
              <CodeEditor />
            </div>
          </EditorContextMenu>
        ) : (
          <div className={hasTabs ? 'h-full' : 'hidden'}>
            <CodeEditor />
          </div>
        )}
        {!hasTabs && (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FileTextIcon />
              </EmptyMedia>
              <EmptyTitle>{t('workspace.editor.noTabs')}</EmptyTitle>
              <EmptyDescription>{t('workspace.editor.noTabsDescription')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </section>
  );
}
