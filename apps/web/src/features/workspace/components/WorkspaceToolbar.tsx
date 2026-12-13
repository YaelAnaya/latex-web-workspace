import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDownIcon, ChevronRightIcon, EllipsisIcon, FileCode2Icon, FolderIcon, SettingsIcon, SigmaIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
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
import { cn } from '@/lib/utils';
import { COMPACT_VIEWS, useLayoutStore } from '@/stores/layout-store';
import { compilerOptionClass } from '../toolbar-styles';
import { LayoutMenu } from './LayoutMenu';

export interface WorkspaceToolbarProps {
  project: Project;
  compact: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Build, Cancel and Auto (features/build BuildControls). */
  buildControls: React.ReactNode;
  /** Engine picker (features/build EngineMenu). */
  engineMenu: React.ReactNode;
  /** Items of the root-file menu (features/build RootTexMenuItems). */
  rootMenu: React.ReactNode;
  /** Build phase + PDF freshness (features/build BuildStatusSegment). */
  buildStatus: React.ReactNode;
}

const STROKE = 1.5;
const crumbSep = <ChevronRightIcon aria-hidden strokeWidth={STROKE} className="size-3.5 shrink-0 text-muted-foreground" />;

/**
 * Editor top bar (Línea): logo back to Projects, breadcrumb (Projects › project › file), then the
 * compiler options (build, engine, root file, auto, status) and the layout menu. Formatting and
 * insert tools live in the editor toolbar; panel toggles live only in the layout menu.
 */
export function WorkspaceToolbar({ project, compact, sidebarOpen, onToggleSidebar, buildControls, engineMenu, rootMenu, buildStatus }: WorkspaceToolbarProps) {
  const { t } = useTranslation();
  const projects = useQuery(projectsQueryOptions());
  const activePath = useEditorTabs().activePath;
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const compactView = useLayoutStore((s) => s.compactView);
  const setCompactView = useLayoutStore((s) => s.setCompactView);
  const rootTex = project.settings?.rootTex ?? null;
  const fileName = activePath ? activePath.slice(activePath.lastIndexOf('/') + 1) : null;

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-2" role="toolbar" aria-label={project.displayName}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            to="/projects"
            aria-label={t('workspace.toolbar.backToProjects')}
            className="grid size-8 shrink-0 place-items-center bg-foreground text-background outline-offset-2 transition-transform duration-150 ease-out active:scale-[0.96]"
          >
            <SigmaIcon aria-hidden strokeWidth={2} className="size-4" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('workspace.toolbar.backToProjects')}</TooltipContent>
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

      <div role="group" aria-label={t('workspace.toolbar.compiler')} className="flex min-w-0 items-center gap-1.5">
        {buildControls}
        {engineMenu}
        <DropdownMenu>
          <DropdownMenuTrigger className={compilerOptionClass} title={t('workspace.toolbar.rootFile')}>
            <FileCode2Icon aria-hidden strokeWidth={STROKE} className="size-4 text-muted-foreground" />
            <span className="text-muted-foreground">{t('workspace.toolbar.root')}</span>
            <span className="truncate font-mono text-[12px]">{rootTex ?? t('workspace.toolbar.noRoot')}</span>
            <ChevronDownIcon aria-hidden strokeWidth={STROKE} className="size-3.5 shrink-0 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel>{t('workspace.toolbar.rootFile')}</DropdownMenuLabel>
            {rootMenu}
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/projects/$projectId/settings" params={{ projectId: project.id }}>
                {t('build.toolbar.rootSettings')}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex h-8 items-center text-[12px]">{buildStatus}</div>
      </div>

      {compact && pdfVisible && (
        <div role="group" aria-label={t('workspace.toolbar.compactView')} className="flex border border-border p-0.5">
          {[COMPACT_VIEWS.EDITOR, COMPACT_VIEWS.PDF].map((view) => (
            <Button key={view} size="xs" variant={compactView === view ? 'secondary' : 'ghost'} aria-pressed={compactView === view} onClick={() => setCompactView(view)}>
              {view === COMPACT_VIEWS.EDITOR ? t('workspace.toolbar.showEditor') : t('workspace.toolbar.showPdf')}
            </Button>
          ))}
        </div>
      )}

      <span aria-hidden className="mx-0.5 h-5 w-px bg-border" />
      <LayoutMenu sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar} />
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t('workspace.toolbar.more')}
          className={cn('grid size-8 place-items-center text-muted-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.96] data-[state=open]:bg-muted')}
        >
          <EllipsisIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem asChild>
            <Link to="/projects/$projectId/settings" params={{ projectId: project.id }}>
              <SlidersHorizontalIcon />
              {t('workspace.toolbar.settings')}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/config">
              <SettingsIcon />
              {t('workspace.toolbar.appSettings')}
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
