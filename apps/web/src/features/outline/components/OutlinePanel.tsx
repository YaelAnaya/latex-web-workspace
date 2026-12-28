import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/app/states/EmptyState';
import type { ProjectEditor } from '@/features/editor/lib/project-editor';
import { PanelHeader } from '@/features/projects/components/Explorer';
import { useSelectionStore } from '@/stores/selection-store';
import { descendants, numberWidths, subtreeCounts, type DocumentToc, type TocCounts, type TocEntry, type TocFloat } from '../lib/document-toc';
import { useOutlineState } from '../lib/use-outline-state';
import { Collapse, FloatRow, HeadingRow, OutlineToolbar } from './OutlineRows';
import './outline.css';

/** Left padding of a root row, and the indent per level (a child's chevron sits under its parent's number). */
const GUTTER = 8;
const STEP = 14;

/**
 * "Esquema": the active document's table of contents (FR-10). Single-line rows numbered like
 * LaTeX; figures and tables by caption behind a switch; search; folding that animates its height
 * so what is below slides instead of jumping. Built locally from the buffer (`document-toc`), so
 * it follows unsaved edits and works without TexLab. The row the cursor is in is marked.
 */
export function OutlinePanel({ projectEditor }: { projectEditor: ProjectEditor }) {
  const { t } = useTranslation();
  const outline = useSyncExternalStore(projectEditor.outline.subscribe, projectEditor.outline.getSnapshot, projectEditor.outline.getSnapshot);

  let body: React.ReactNode;
  if (!outline.path || !outline.toc) body = <EmptyState size="panel" illustration="outline" title={t('editor.outline.empty')} description={t('docs.outline.noDocument')} />;
  else if (outline.toc.entries.length === 0) body = <EmptyState size="panel" illustration="outline" title={t('editor.outline.empty')} description={t('docs.outline.noSections')} />;
  // Keyed by document: folding and search belong to the file they were made in.
  else body = <OutlineTree key={outline.path} toc={outline.toc} onReveal={(line) => void projectEditor.reveal({ path: outline.path!, range: { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } } })} />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('editor.outline.title')} />
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </div>
  );
}

function OutlineTree({ toc, onReveal }: { toc: DocumentToc; onReveal: (line: number) => void }) {
  const { t } = useTranslation();
  const cursorLine = useSelectionStore((st) => st.cursor?.line ?? null);
  const floatLabel = useCallback((f: TocFloat) => t(f.kind === 'figure' ? 'docs.outline.figure' : 'docs.outline.table', { number: f.number }), [t]);
  const s = useOutlineState(toc, cursorLine, floatLabel);
  const widths = numberWidths(toc);
  const roots = toc.roots.map((i) => toc.entries[i]!).filter(s.inSearch);

  const describe = (c: TocCounts) =>
    [c.figures && t('docs.outline.figures', { count: c.figures }), c.tables && t('docs.outline.tables', { count: c.tables }), c.equations && t('docs.outline.equations', { count: c.equations })]
      .filter(Boolean)
      .join(' · ');
  const info = (e: TocEntry) => {
    if (!s.isCollapsed(e)) return describe(e.own);
    const subs = descendants(toc, e).length;
    return [subs && t('docs.outline.subsections', { count: subs }), describe(subtreeCounts(toc, e))].filter(Boolean).join(' · ');
  };

  const branch = (e: TocEntry): React.ReactNode => {
    const floats = s.floatsOf(e);
    // While the figures/tables group closes, keep its rows mounted so the exit can animate.
    const listed = floats.length > 0 || s.searching ? floats : toc.floats.filter((f) => f.entry === e.index);
    const children = e.children.map((i) => toc.entries[i]!).filter(s.inSearch);
    const foldable = s.canFold(e) && !s.searching;
    const open = !s.isCollapsed(e);
    const childIndent = GUTTER + (e.depth + 1) * STEP;
    return (
      <li key={e.index} role="treeitem" aria-expanded={foldable ? open : undefined} aria-selected={s.activeEntry?.index === e.index} className={e.depth === 0 ? 'mt-1 first:mt-0' : undefined}>
        <HeadingRow entry={e} s={s} numberCh={widths[e.depth]!} indent={GUTTER + e.depth * STEP} info={info(e)} onReveal={onReveal} />
        {(listed.length > 0 || children.length > 0) && (
          <Collapse open={open}>
            <ul role="group">
              {/* Own figures/tables come before subsections: that is their place in the document. */}
              {listed.length > 0 && (
                <li role="none">
                  <Collapse open={floats.length > 0}>
                    <ul role="group">
                      {listed.map((f) => (
                        <li key={`${f.kind}${f.number}`} role="treeitem" aria-selected={s.activeFloat === f}>
                          <FloatRow f={f} s={s} indent={childIndent} label={floatLabel(f)} onReveal={onReveal} />
                        </li>
                      ))}
                    </ul>
                  </Collapse>
                </li>
              )}
              {children.map(branch)}
            </ul>
          </Collapse>
        )}
      </li>
    );
  };

  return (
    <>
      <OutlineToolbar s={s} />
      <div className="outline-fade min-h-0 flex-1 overflow-auto py-1.5">
        {roots.length === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-pretty text-muted-foreground">{t('docs.outline.noMatches', { query: s.q })}</p>
        ) : (
          // One tab stop: the tree takes focus and hands it to the current row (or the first one).
          <ul
            role="tree"
            aria-label={t('editor.outline.title')}
            tabIndex={0}
            onKeyDown={rovingKeys}
            onFocus={(ev) => {
              if (ev.target !== ev.currentTarget) return;
              const rows = visibleRows(ev.currentTarget);
              (rows.find((r) => r.getAttribute('aria-current') === 'location') ?? rows[0])?.focus();
            }}
            className="outline-none"
          >
            {roots.map(branch)}
          </ul>
        )}
      </div>
    </>
  );
}

/** Rows that can take focus: those inside folded (inert) groups can't. */
const visibleRows = (tree: HTMLElement) => Array.from(tree.querySelectorAll<HTMLElement>('[data-outline-row]')).filter((r) => !r.closest('[inert]'));

/** ↑/↓/Home/End move between visible rows. */
function rovingKeys(event: React.KeyboardEvent<HTMLElement>) {
  const rows = visibleRows(event.currentTarget);
  const index = rows.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1 }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
}
