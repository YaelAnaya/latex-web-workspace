import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ChevronDownIcon,
  FileCode2Icon,
  FolderIcon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  SettingsIcon,
  SigmaIcon,
  SlidersHorizontalIcon,
  TableIcon,
} from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { projectsQueryOptions } from '@/features/projects/api';
import type { Project } from '@/lib/api-contract';
import { COMPACT_VIEWS, useLayoutStore } from '@/stores/layout-store';
import { SHORTCUT_LABELS } from '../shortcuts';

export interface WorkspaceToolbarProps {
  project: Project;
  compact: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Build, Cancel and Auto (features/build BuildControls). */
  buildControls: React.ReactNode;
  /** Items of the root-file menu (features/build RootTexMenuItems). */
  rootMenu: React.ReactNode;
  /** Visual builders (FR-13/15): enabled only while a .tex document is active. */
  builders: { canInsert: boolean; onEquation: () => void; onTable: () => void };
}

export function WorkspaceToolbar({ project, compact, sidebarOpen, onToggleSidebar, buildControls, rootMenu, builders }: WorkspaceToolbarProps) {
  const { t } = useTranslation();
  // A builder dialog takes focus itself; the menu must not hand it back to its trigger.
  const builderRequested = useRef(false);
  const projects = useQuery(projectsQueryOptions());
  const pdfVisible = useLayoutStore((s) => s.pdfVisible);
  const panelVisible = useLayoutStore((s) => s.panelVisible);
  const togglePdf = useLayoutStore((s) => s.togglePdf);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const compactView = useLayoutStore((s) => s.compactView);
  const setCompactView = useLayoutStore((s) => s.setCompactView);
  const rootTex = project.settings?.rootTex ?? null;

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-2" role="toolbar" aria-label={project.displayName}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="max-w-56 font-medium" aria-label={`${t('projects.switcher.label')}: ${project.displayName}`}>
            <FolderIcon data-icon="inline-start" />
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
          <DropdownMenuGroup>
            <DropdownMenuItem asChild>
              <Link to="/projects">{t('projects.switcher.all')}</Link>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="max-w-48 text-muted-foreground" aria-label={`${t('workspace.toolbar.rootFile')}: ${rootTex ?? t('workspace.toolbar.noRoot')}`}>
            <FileCode2Icon data-icon="inline-start" />
            <span className="truncate font-mono text-[12px]">{rootTex ?? t('workspace.toolbar.noRoot')}</span>
            <ChevronDownIcon data-icon="inline-end" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>{t('workspace.toolbar.rootFile')}</DropdownMenuLabel>
          {rootMenu}
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem asChild>
              <Link to="/projects/$projectId/settings" params={{ projectId: project.id }}>
                {t('build.toolbar.rootSettings')}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="mx-auto flex items-center gap-3">{buildControls}</div>

      {compact && pdfVisible && (
        <div role="group" aria-label={t('workspace.toolbar.compactView')} className="flex rounded-md border border-border p-0.5">
          {[COMPACT_VIEWS.EDITOR, COMPACT_VIEWS.PDF].map((view) => (
            <Button
              key={view}
              size="xs"
              variant={compactView === view ? 'secondary' : 'ghost'}
              aria-pressed={compactView === view}
              onClick={() => setCompactView(view)}
            >
              {view === COMPACT_VIEWS.EDITOR ? t('workspace.toolbar.showEditor') : t('workspace.toolbar.showPdf')}
            </Button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-0.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="text-muted-foreground">
              <SigmaIcon data-icon="inline-start" />
              {t('workspace.toolbar.insert')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              if (!builderRequested.current) return;
              builderRequested.current = false;
              event.preventDefault();
            }}
          >
            <DropdownMenuGroup>
              <DropdownMenuItem
                disabled={!builders.canInsert}
                onSelect={() => {
                  builderRequested.current = true;
                  builders.onEquation();
                }}
              >
                <SigmaIcon />
                {t('workspace.toolbar.equation')}
                <DropdownMenuShortcut>{SHORTCUT_LABELS.insertEquation()}</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!builders.canInsert}
                onSelect={() => {
                  builderRequested.current = true;
                  builders.onTable();
                }}
              >
                <TableIcon />
                {t('workspace.toolbar.table')}
                <DropdownMenuShortcut>{SHORTCUT_LABELS.insertTable()}</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        <IconButton label={t('workspace.toolbar.toggleSidebar')} shortcut={SHORTCUT_LABELS.toggleSidebar()} aria-pressed={sidebarOpen} onClick={onToggleSidebar}>
          <PanelLeftIcon />
        </IconButton>
        <IconButton label={t('workspace.toolbar.togglePanel')} shortcut={SHORTCUT_LABELS.togglePanel()} aria-pressed={panelVisible} onClick={togglePanel}>
          <PanelBottomIcon />
        </IconButton>
        <IconButton label={t('workspace.toolbar.togglePdf')} aria-pressed={pdfVisible} onClick={togglePdf}>
          <PanelRightIcon />
        </IconButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        <IconButton label={t('workspace.toolbar.settings')} asChild>
          <Link to="/projects/$projectId/settings" params={{ projectId: project.id }}>
            <SlidersHorizontalIcon />
          </Link>
        </IconButton>
        <IconButton label={t('workspace.toolbar.appSettings')} asChild>
          <Link to="/settings">
            <SettingsIcon />
          </Link>
        </IconButton>
      </div>
    </header>
  );
}
