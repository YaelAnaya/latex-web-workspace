import { FileTextIcon } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/app/states/EmptyState';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
import type { ProjectEditor } from '../lib/project-editor';
import type { LspLocation } from '../lib/lsp-adapter';
import { groupByPath } from '../lib/locations';

/** Bottom panel "References" tab: LSP references / multiple definitions, grouped by file. */
export function ReferencesPanel({ projectEditor }: { projectEditor: ProjectEditor }) {
  const { t } = useTranslation();
  const state = useSyncExternalStore(projectEditor.references.subscribe, projectEditor.references.getSnapshot, projectEditor.references.getSnapshot);

  if (state.status === 'loading') return <PanelSkeleton variant="lines" rows={5} label={t('docs.references.loading')} />;
  if (state.status === 'idle') return <EmptyState size="panel" illustration="references" title={t('docs.references.emptyTitle')} description={t('docs.references.hint')} />;
  if (state.locations.length === 0) {
    // A search that found nothing stays a quiet one-liner, not the illustration.
    return (
      <p role="status" className="px-3 py-2 text-[13px] text-muted-foreground">
        {t('docs.references.none', { query: state.query })}
      </p>
    );
  }

  const groups = groupByPath(state.locations);
  const lineText = (location: LspLocation) => {
    const doc = projectEditor.session.getState(location.path)?.doc;
    if (!doc || location.range.start.line + 1 > doc.lines) return null;
    return doc.line(location.range.start.line + 1).text.trim();
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      <p className="shrink-0 px-3 py-1.5 text-[12px] text-muted-foreground" role="status">
        {t(state.kind === 'definitions' ? 'docs.references.definitionsSummary' : 'docs.references.summary', {
          count: state.locations.length,
          files: groups.length,
          query: state.query,
        })}
      </p>
      <ul className="min-h-0 flex-1 overflow-auto pb-2" aria-label={t('editor.panel.references')}>
        {groups.map(([path, list]) => (
          <li key={path}>
            <p className="flex items-center gap-1.5 px-3 py-1 font-medium">
              <FileTextIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="truncate">{path}</span>
              <span className="text-[12px] text-muted-foreground tabular-nums">({list.length})</span>
            </p>
            <ul>
              {list.map((location) => {
                const text = lineText(location);
                return (
                  <li key={`${location.range.start.line}:${location.range.start.character}`}>
                    <button
                      type="button"
                      onClick={() => void projectEditor.reveal(location)}
                      className="flex w-full items-baseline gap-2 py-0.5 pr-3 pl-8 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <span className="shrink-0 font-mono text-[12px] text-muted-foreground tabular-nums">
                        {location.range.start.line + 1}:{location.range.start.character + 1}
                      </span>
                      <span className="truncate font-mono text-[12px]">{text ?? path}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
