import { Link } from '@tanstack/react-router';
import { ChevronDownIcon, FolderOpenIcon, PanelRightIcon, TelescopeIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InlineError } from '@/components/app/states/InlineError';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLibrary } from '@/features/library/api';
import { ViewHeader } from '@/features/shell/ViewHeader';
import type { Project } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { useFindings, useResearchSessions } from '../findings-api';
import { articleRows } from '../lib/articles';
import type { ResearchView } from '../lib/findings';
import { useDecisions } from '../use-decisions';
import { ArticlePanel } from './ArticlePanel';
import { DecisionLine, PaneSplit } from './Panes';
import { ProjectSwitch } from './ProjectSwitch';
import { ArticlesView, GapsView, MatrixView, SearchesView, type ViewProps } from './ResearchViews';
import { SummaryPane } from './Summary';

const ARTICLE_VIEWS = ['articles', 'pending', 'partial'] as const;
const OTHER_VIEWS = ['matrix', 'gaps', 'searches'] as const;

export interface ResearchWorkspaceProps {
  project: Pick<Project, 'id' | 'displayName'>;
  onProject: (projectId: string) => void;
  view: ResearchView;
  onView: (view: ResearchView) => void;
  /** What is open: an article, a finding or a search. */
  open: string | undefined;
  onOpen: (id: string | undefined) => void;
}

/** The research of a project (ADR-0018): its articles, the matrix, the gaps and the searches, in one table. An article opens over the table; the rest, beside it. */
export function ResearchWorkspace({ project, onProject, view, onView, open, onOpen }: ResearchWorkspaceProps) {
  const { t } = useTranslation();
  const findings = useFindings(project.id);
  const sessions = useResearchSessions(project.id);
  const library = useLibrary();
  const all = findings.data ?? [];
  const decisions = useDecisions(project.id);
  const articles = articleRows(all, library.data ?? []);
  const listed = ARTICLE_VIEWS.some((v) => v === view);
  // Among the articles, an address with a finding (the old ones) opens its article.
  const article = open ? (articles.find((a) => a.id === open) ?? (listed ? articles.find((a) => a.findings.some((f) => f.id === open)) : undefined)) : undefined;
  // An article opened from a finding covers it: closing goes back to it.
  const [behind, setBehind] = useState<string>();
  const opener = useRef<Element | null>(null);
  // The summary and what is open share the place beside the table: one at a time.
  const [summary, setSummary] = useState(false);
  const summaryButton = useRef<HTMLButtonElement>(null);
  const closeSummary = () => {
    setSummary(false);
    summaryButton.current?.focus();
  };
  const openItem = (id: string | undefined) => {
    if (id) setSummary(false);
    if (id && !article && articles.some((a) => a.id === id)) {
      opener.current = document.activeElement;
      setBehind(open);
    }
    onOpen(id);
  };
  const closeArticle = () => {
    const row = document.querySelector<HTMLElement>('#main tr[data-row][aria-current]');
    onOpen(behind);
    setBehind(undefined);
    // Back to the row or the link it came from.
    const to = row ?? opener.current;
    if (to instanceof HTMLElement && to.isConnected) to.focus({ preventScroll: true });
  };
  // Each view draws its own toolbar: the focus goes on in the menu of the new one.
  const viewMenu = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);
  useEffect(() => {
    if (changed.current) viewMenu.current?.focus();
    changed.current = false;
  }, [view]);
  const changeView = (next: ResearchView) => {
    changed.current = next !== view;
    setBehind(undefined);
    onView(next);
  };
  const counts: Record<ResearchView, number> = {
    articles: articles.length,
    pending: articles.filter((a) => a.pending > 0).length,
    partial: articles.filter((a) => a.review?.coverage !== 'full_text').length,
    matrix: articles.filter((a) => a.evidence.some((f) => f.status !== 'rejected')).length,
    gaps: all.filter((f) => f.kind === 'gap').length,
    searches: sessions.data?.length ?? 0,
  };
  const source = view === 'searches' ? sessions : findings;
  const failed = source.isError && !source.data;

  const option = (v: ResearchView) => (
    <DropdownMenuRadioItem key={v} value={v}>
      <span className="min-w-0 flex-1">{t(`research.views.${v}`)}</span>
      <span className="text-[12px] text-muted-foreground tabular-nums">{counts[v]}</span>
    </DropdownMenuRadioItem>
  );
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={viewMenu}
        aria-label={t('research.views.label', { view: t(`research.views.${view}`) })}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 border border-border bg-background px-2 text-[13px] font-medium outline-none hover:bg-muted focus-visible:border-ring data-[state=open]:bg-muted"
      >
        {t(`research.views.${view}`)}
        <span className="font-normal text-muted-foreground tabular-nums">{counts[view]}</span>
        <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuRadioGroup value={view} onValueChange={(v) => changeView(v as ResearchView)}>
          {ARTICLE_VIEWS.map(option)}
          <DropdownMenuSeparator />
          {OTHER_VIEWS.map(option)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const props: ViewProps = {
    projectId: project.id,
    findings: all,
    sessions: sessions.data ?? [],
    references: library.data ?? [],
    loading: source.isPending,
    decisions,
    open: article ? (listed ? article.id : behind) : open,
    onOpen: openItem,
    menu,
    frame: ({ toolbar, selecting, actions, table, pane, articleIds = [], footer }) => {
      const shown = summary && !pane;
      return (
      <div
        className="flex h-full min-h-0 flex-col bg-background"
        onKeyDown={(e) => {
          // Menus and popovers are portals and close themselves; the fields use Escape too.
          if (e.key !== 'Escape' || e.defaultPrevented || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('input, [data-dragging]')) return;
          if (article) closeArticle();
          else if (pane) onOpen(undefined);
          else if (shown) closeSummary();
        }}
      >
        <ViewHeader
          icon={TelescopeIcon}
          parents={[t('research.title')]}
          title={project.displayName}
          heading={<ProjectSwitch project={project} onChange={onProject} />}
          actions={
            <>
              {actions}
              <Button
                ref={summaryButton}
                size="sm"
                variant="outline"
                aria-pressed={shown}
                className={cn(shown && 'bg-muted')}
                onClick={() => {
                  if (open) onOpen(undefined);
                  setBehind(undefined);
                  setSummary(!shown);
                }}
              >
                <PanelRightIcon data-icon="inline-start" />
                {t('research.summary.title')}
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link to="/projects/$projectId" params={{ projectId: project.id }}>
                  <FolderOpenIcon data-icon="inline-start" />
                  {t('research.openProject')}
                </Link>
              </Button>
            </>
          }
          selecting={selecting ?? false}
          toolbar={toolbar}
        />
        <PaneSplit pane={failed ? null : pane || (shown && <SummaryPane findings={all} sessions={sessions.data ?? []} onView={changeView} onClose={closeSummary} />)} onClose={() => (pane ? onOpen(undefined) : closeSummary())}>
          {/* Positioned: the text for screen readers inside it must not widen the page. */}
          <main id="main" tabIndex={-1} className="relative min-h-0 min-w-0 flex-1 overflow-auto outline-none">
            {failed ? <InlineError title={t('research.loadFailed')} error={source.error} onRetry={() => void source.refetch()} retrying={source.isFetching} /> : table}
          </main>
        </PaneSplit>
        {/* With an article open, the line is in its panel. */}
        {!article && <DecisionLine decisions={decisions} />}
        {footer}
        <ArticlePanel article={article} ids={articleIds} loading={library.isPending} decisions={decisions} onOpen={openItem} onClose={closeArticle} />
      </div>
      );
    },
  };
  if (view === 'matrix') return <MatrixView {...props} />;
  if (view === 'gaps') return <GapsView {...props} />;
  if (view === 'searches') return <SearchesView {...props} />;
  return <ArticlesView key={view} view={view} {...props} />;
}
