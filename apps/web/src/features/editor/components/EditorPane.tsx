import { FileTextIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useEditorTabs } from '../editor-context';
import { CodeEditor } from './CodeEditor';
import { EditorTabs } from './EditorTabs';

export function EditorPane({ onRequestClose, recoveryPending }: { onRequestClose: (path: string) => void; recoveryPending?: readonly string[] }) {
  const { t } = useTranslation();
  const { tabs, activePath } = useEditorTabs();
  const hasTabs = tabs.length > 0;

  return (
    <section aria-label={t('workspace.editor.tabsLabel')} className="flex h-full min-h-0 flex-col bg-background">
      <EditorTabs onRequestClose={onRequestClose} {...(recoveryPending ? { recoveryPending } : {})} />
      <div
        id="editor-tabpanel"
        role={hasTabs ? 'tabpanel' : undefined}
        aria-labelledby={activePath ? `editor-tab-${activePath}` : undefined}
        className="relative min-h-0 flex-1"
      >
        {/* Kept mounted so the view (and per-tab states) survive the empty state. */}
        <div className={hasTabs ? 'h-full' : 'hidden'}>
          <CodeEditor />
        </div>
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
