import { EditorView } from '@codemirror/view';
import { ChevronRightIcon } from 'lucide-react';
import { Fragment, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelectionStore } from '@/stores/selection-store';
import { useEditorSessionInstance, useEditorTabs } from '../editor-context';
import { environmentsAt, headingsOf, inPreamble, sectionPathAt, type SectionHeading } from '../lib/document-structure';
import { LANGUAGE_IDS, languageIdForPath } from '../lib/languages';

/** Above this size the cursor-driven environment scan is skipped (it reads the text up to the cursor). */
const MAX_ENV_SCAN = 400_000;

/**
 * Where the cursor is: `Arquitectura › Objetivos › itemize › enumerate`.
 * Sections are buttons that jump to their heading; environments are plain
 * text. Updates with the cursor, never animates.
 */
export function EditorBreadcrumb() {
  const { t } = useTranslation();
  const session = useEditorSessionInstance();
  const { activePath } = useEditorTabs();
  const cursor = useSelectionStore((s) => s.cursor);
  const isLatex = activePath !== null && languageIdForPath(activePath) === LANGUAGE_IDS.LATEX;

  const crumbs = useMemo(() => {
    const view = session.getView();
    if (!view || !isLatex || !cursor) return null;
    const { doc } = view.state;
    const head = view.state.selection.main.head;
    return {
      sections: sectionPathAt(headingsOf(doc), head),
      envs: doc.length <= MAX_ENV_SCAN ? environmentsAt(doc, head) : [],
      preamble: inPreamble(doc, head),
    };
    // `cursor` changes with every caret move and edit; the view is read at that moment.
  }, [session, isLatex, cursor]);

  if (!crumbs) return <div className="min-w-0 flex-1" />;

  const reveal = (heading: SectionHeading) => {
    const view = session.getView();
    if (!view) return;
    view.dispatch({ selection: { anchor: heading.from }, effects: EditorView.scrollIntoView(heading.from, { y: 'start', yMargin: 8 }) });
    view.focus();
  };

  const items: React.ReactNode[] = [];
  if (crumbs.preamble) items.push(<span className="shrink-0 text-muted-foreground">{t('workspace.editorToolbar.preamble')}</span>);
  crumbs.sections.forEach((heading, i) => {
    const current = i === crumbs.sections.length - 1;
    items.push(
      <button
        type="button"
        title={heading.title}
        onClick={() => reveal(heading)}
        aria-current={current && crumbs.envs.length === 0 ? 'location' : undefined}
        className="min-w-[4ch] truncate px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[current]:text-foreground"
        data-current={current || undefined}
      >
        {heading.title || `\\${heading.command}`}
      </button>,
    );
  });
  crumbs.envs.forEach((env, i) =>
    items.push(
      <span className="min-w-[4ch] truncate px-1 font-mono text-[11.5px] text-muted-foreground data-[current]:text-foreground" data-current={i === crumbs.envs.length - 1 || undefined}>
        {env}
      </span>,
    ),
  );

  return (
    <nav aria-label={t('workspace.editorToolbar.breadcrumb')} className="flex min-w-0 flex-1 items-center text-[12.5px]">
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <ChevronRightIcon aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0 text-muted-foreground/70" />}
          {item}
        </Fragment>
      ))}
    </nav>
  );
}
