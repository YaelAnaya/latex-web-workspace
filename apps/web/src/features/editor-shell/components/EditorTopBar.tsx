import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDownIcon, ChevronRightIcon, FolderIcon, TelescopeIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PliegoMark } from '@/components/app/brand/PliegoMark';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { useEditorTabs } from '@/features/editor/editor-context';
import { projectsQueryOptions } from '@/features/projects/api';
import type { Project } from '@/lib/api-contract';
import { COMPACT_VIEWS, useLayoutStore } from '@/stores/layout-store';
import { LayoutMenu } from './LayoutMenu';

export interface EditorTopBarProps {
  project: Project;
  compact: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Compile button + automatic build toggle (features/build CompileControls). */
  compiler: React.ReactNode;
  /** ⋯ panel: build status, engine / root file, build actions, settings (features/build CompileOptionsPanel). */
  more: React.ReactNode;
}

const STROKE = 1.5;
const crumbSep = <ChevronRightIcon aria-hidden strokeWidth={STROKE} className="size-3.5 shrink-0 text-muted-foreground" />;

/**
 * Editor top bar (Línea + "Tarjetas"): logo back to Projects, breadcrumb (Projects › project › file),
 * then the compiler group (compile, automatic build), the layout menu and ⋯ with every other build
 * option. Build outcomes are toasts. Formatting and insert tools live in the editor toolbar.
 */
export function EditorTopBar({ project, compact, sidebarOpen, onToggleSidebar, compiler, more }: EditorTopBarProps) {
  const { t } = useTranslation();
  const projects = useQuery(projectsQueryOptions());
  const activePath = useEditorTabs().activePath;
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const compactView = useLayoutStore((s) => s.compactView);
  const setCompactView = useLayoutStore((s) => s.setCompactView);
  const fileName = activePath ? activePath.slice(activePath.lastIndexOf('/') + 1) : null;

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-2" role="toolbar" aria-label={project.displayName}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/projects"
            aria-label={t('editor.toolbar.backToProjects')}
            className="grid size-8 shrink-0 place-items-center text-foreground outline-offset-2 transition-transform duration-150 ease-out hover:bg-muted active:scale-[0.96]"
          >
            <PliegoMark className="size-7" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('editor.toolbar.backToProjects')}</TooltipContent>
      </Tooltip>

      <nav aria-label={t('shell.breadcrumb')} className="flex min-w-0 items-center gap-1 text-[13px]">
        <Link to="/projects" className="shrink-0 px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring">
          {t('shell.nav.projects')}
        </Link>
        {crumbSep}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="max-w-56 min-w-0 font-medium" aria-label={`${t('projects.switcher.label')}: ${project.displayName}`}>
              <span className="truncate">{project.displayName}</span>
              <ChevronDownIcon data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuItem asChild>
              <Link to="/projects/$projectId/research" params={{ projectId: project.id }}>
                <TelescopeIcon />
                {t('research.title')}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t('projects.switcher.label')}</DropdownMenuLabel>
            <DropdownMenuGroup>
              {(projects.data ?? []).slice(0, 8).map((p) => (
                <DropdownMenuItem key={p.id} asChild disabled={p.id === project.id}>
                  <Link to="/projects/$projectId" params={{ projectId: p.id }}>
                    <FolderIcon />
                    <span className="truncate">{p.displayName}</span>
                  </Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/projects">{t('projects.switcher.all')}</Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {fileName && (
          <>
            {crumbSep}
            <span className="truncate px-1" title={activePath ?? undefined}>
              {fileName}
            </span>
          </>
        )}
      </nav>

      <span className="flex-1" />

      {compiler}

      {compact && pdfVisible && (
        <div role="group" aria-label={t('editor.toolbar.compactView')} className="flex border border-border p-0.5">
          {[COMPACT_VIEWS.EDITOR, COMPACT_VIEWS.PDF].map((view) => (
            <Button key={view} size="xs" variant={compactView === view ? 'secondary' : 'ghost'} aria-pressed={compactView === view} onClick={() => setCompactView(view)}>
              {view === COMPACT_VIEWS.EDITOR ? t('editor.toolbar.showEditor') : t('editor.toolbar.showPdf')}
            </Button>
          ))}
        </div>
      )}

      <span aria-hidden className="mx-0.5 h-5 w-px bg-border" />
      <LayoutMenu sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar} />
      {more}
    </header>
  );
}
