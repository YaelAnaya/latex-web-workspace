import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { ArchiveIcon, EllipsisIcon, FolderClosedIcon, LibraryBigIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon, Settings2Icon, SigmaIcon, Trash2Icon, type LucideIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useFilteredProjects } from '@/features/projects/api';
import { useCreateWorkspace, useWorkspaces } from '@/features/workspaces/api';
import type { Workspace } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { useShellStore } from '@/stores/shell-store';
import { VIEW_FILTER_ID } from './ViewHeader';

const SIDEBAR_WIDTH = { EXPANDED: 240, COLLAPSED: 52 } as const;

/* mfb: one 1.5 stroke beside regular text; icons recolor through currentColor. */
const ICON = 'size-4 shrink-0';
const STROKE = 1.5;
const swap = 'transition-[opacity,filter,scale] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none';

/** Logo that hides the collapse trigger: hover/focus swaps the mark for the panel icon. */
function LogoToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const Icon = collapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon;
  const label = collapsed ? t('shell.expand') : t('shell.collapse');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={label}
          aria-expanded={!collapsed}
          aria-controls="app-sidebar"
          className="group relative grid size-8 shrink-0 place-items-center bg-foreground text-background outline-offset-2 transition-transform duration-150 ease-out active:scale-[0.96] after:absolute after:-inset-1"
        >
          {/* An icon, not text: the button's accessible name is its action (axe: label-content-name-mismatch). */}
          <SigmaIcon aria-hidden strokeWidth={2} className={cn('size-4', swap, 'group-hover:scale-[0.25] group-hover:opacity-0 group-hover:blur-[4px] group-focus-visible:scale-[0.25] group-focus-visible:opacity-0 group-focus-visible:blur-[4px]')} />
          <Icon aria-hidden strokeWidth={STROKE} className={cn('absolute size-4', swap, 'scale-[0.25] opacity-0 blur-[4px] group-hover:scale-100 group-hover:opacity-100 group-hover:blur-none group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:blur-none')} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function itemClass(collapsed: boolean, active = false) {
  return cn(
    'relative flex h-8 w-full items-center gap-2.5 text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground',
    collapsed ? 'justify-center px-0' : 'px-3',
    active && 'bg-muted font-medium text-foreground',
  );
}

function WithTooltip({ collapsed, label, children }: { collapsed: boolean; label: string; children: React.ReactElement }) {
  if (!collapsed) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function NavItem({ to, icon: Icon, label, collapsed, count }: { to: '/projects' | '/library' | '/archive' | '/trash' | '/config'; icon: LucideIcon; label: string; collapsed: boolean; count?: number }) {
  const active = useRouterState({ select: (s) => s.location.pathname === to || (to === '/projects' && /^\/projects\/[^/]+\/settings$/.test(s.location.pathname)) });
  return (
    <WithTooltip collapsed={collapsed} label={label}>
      <Link to={to} aria-current={active ? 'page' : undefined} className={itemClass(collapsed, active)}>
        <Icon aria-hidden strokeWidth={STROKE} className={ICON} />
        <span className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>{label}</span>
        {!collapsed && count !== undefined && (
          <span aria-hidden className="text-[11px] text-muted-foreground tabular-nums">
            {count}
          </span>
        )}
      </Link>
    </WithTooltip>
  );
}

/** Focuses the current view's search box (same as ⌘K). */
function SearchButton({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const focus = () => document.getElementById(VIEW_FILTER_ID)?.focus();
  if (collapsed) {
    return (
      <WithTooltip collapsed label={t('shell.search')}>
        <button type="button" onClick={focus} aria-label={t('shell.search')} className={itemClass(true)}>
          <SearchIcon aria-hidden strokeWidth={STROKE} className={ICON} />
        </button>
      </WithTooltip>
    );
  }
  return (
    <div className="px-3 pb-1">
      <button type="button" onClick={focus} className="flex h-8 w-full items-center gap-2 border border-border bg-background px-2 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:border-ring">
        <SearchIcon aria-hidden strokeWidth={STROKE} className={ICON} />
        <span className="flex-1 text-left">{t('shell.search')}</span>
        <kbd aria-hidden className="border border-border px-1 font-sans text-[11px]">
          ⌘K
        </kbd>
      </button>
    </div>
  );
}

/** Square monogram for a workspace (the collapsed rail shows only this). */
function Monogram({ name, active }: { name: string; active: boolean }) {
  return (
    <span aria-hidden className={cn('grid size-5 shrink-0 place-items-center text-[10px] font-semibold uppercase', active ? 'bg-foreground text-background' : 'bg-muted text-foreground ring-1 ring-border ring-inset')}>
      {[...name.trim()][0] ?? '·'}
    </span>
  );
}

function WorkspaceItem({ workspace, collapsed, activeId }: { workspace: Workspace; collapsed: boolean; activeId: string | null }) {
  const active = workspace.id === activeId;
  return (
    <WithTooltip collapsed={collapsed} label={workspace.name}>
      <Link to="/workspaces/$workspaceId" params={{ workspaceId: workspace.id }} aria-current={active ? 'page' : undefined} className={itemClass(collapsed, active)}>
        <Monogram name={workspace.name} active={active} />
        <span className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>{workspace.name}</span>
        {!collapsed && (
          <span aria-hidden className="text-[11px] text-muted-foreground tabular-nums">
            {workspace.projectCount}
          </span>
        )}
      </Link>
    </WithTooltip>
  );
}

/** Overflow list ("N more"): every workspace, searchable. */
function MoreWorkspaces({ workspaces, hidden, collapsed, activeId }: { workspaces: Workspace[]; hidden: number; collapsed: boolean; activeId: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matches = workspaces.filter((w) => w.name.toLowerCase().includes(query.trim().toLowerCase()));
  const label = t('shell.more', { count: hidden });
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery('');
      }}
    >
      <WithTooltip collapsed={collapsed} label={label}>
        <Popover.Trigger className={itemClass(collapsed)} aria-label={collapsed ? label : undefined}>
          <EllipsisIcon aria-hidden strokeWidth={STROKE} className={ICON} />
          {!collapsed && <span className="truncate">{label}</span>}
        </Popover.Trigger>
      </WithTooltip>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="start"
          sideOffset={6}
          className="z-50 w-64 origin-(--radix-popover-content-transform-origin) border border-border bg-popover text-[13px] shadow-[0_8px_24px_-12px_rgb(0_0_0/0.25)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97]"
        >
          <label className="flex h-9 items-center gap-2 border-b border-border px-3">
            <SearchIcon aria-hidden strokeWidth={STROKE} className="size-3.5 text-muted-foreground" />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('shell.searchWorkspaces')} aria-label={t('shell.searchWorkspaces')} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" />
          </label>
          <p className="px-3 pt-2 pb-1 text-[11px] text-muted-foreground">{t('shell.allWorkspaces')}</p>
          <ul className="max-h-72 overflow-y-auto pb-1">
            {matches.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    void navigate({ to: '/workspaces/$workspaceId', params: { workspaceId: w.id } });
                  }}
                  className={cn('flex h-8 w-full items-center gap-2 px-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none', w.id === activeId && 'font-medium')}
                >
                  <Monogram name={w.name} active={w.id === activeId} />
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{w.projectCount}</span>
                </button>
              </li>
            ))}
            {matches.length === 0 && <li className="px-3 py-2 text-muted-foreground">{t('shell.noMatch')}</li>}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Inline "new workspace" row: Enter creates and opens it, Escape cancels. */
function CreateWorkspaceRow({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const create = useCreateWorkspace();
  const [name, setName] = useState('');
  const submit = () => {
    if (!name.trim()) return onDone();
    create.mutate(name, {
      onSuccess: (w) => {
        onDone();
        void navigate({ to: '/workspaces/$workspaceId', params: { workspaceId: w.id } });
      },
    });
  };
  return (
    <div className="px-2 py-1">
      <input
        autoFocus
        value={name}
        maxLength={80}
        disabled={create.isPending}
        onChange={(e) => {
          setName(e.target.value);
          create.reset();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
          else if (e.key === 'Escape') onDone();
        }}
        onBlur={() => !name.trim() && onDone()}
        placeholder={t('shell.workspaceName')}
        aria-label={t('shell.workspaceName')}
        aria-invalid={create.isError || undefined}
        className="h-8 w-full border border-input bg-background px-2 text-[13px] outline-none focus-visible:border-ring aria-invalid:border-destructive"
      />
      {create.isError && <p className="pt-1 text-[11.5px] text-error">{errorMessage(create.error)}</p>}
    </div>
  );
}

function WorkspacesSection({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces();
  const max = useShellStore((s) => s.sidebarWorkspaces);
  const [creating, setCreating] = useState(false);
  const activeId = useRouterState({ select: (s) => /^\/workspaces\/([^/]+)/.exec(s.location.pathname)?.[1] ?? null });
  const all = useMemo(() => workspaces.data ?? [], [workspaces.data]);
  const visible = useMemo(() => {
    const head = all.slice(0, max);
    // The open workspace is always reachable in one click, even when it lives in the overflow.
    const active = all.find((w) => w.id === activeId);
    if (active && !head.includes(active)) head[head.length - 1] = active;
    return head;
  }, [activeId, all, max]);
  const hidden = all.length - visible.length;

  const addButton = (
    <WithTooltip collapsed={collapsed} label={t('shell.newWorkspace')}>
      <button
        type="button"
        onClick={() => setCreating(true)}
        aria-label={t('shell.newWorkspace')}
        className={cn(
          'grid shrink-0 place-items-center text-muted-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted hover:text-foreground focus-visible:bg-muted active:scale-[0.96]',
          collapsed ? 'h-9 w-full' : 'size-7',
        )}
      >
        <PlusIcon aria-hidden strokeWidth={STROKE} className="size-4" />
      </button>
    </WithTooltip>
  );

  return (
    <section aria-labelledby="sidebar-workspaces" className="mt-3">
      {collapsed ? (
        <>
          <h2 id="sidebar-workspaces" className="sr-only">
            {t('shell.nav.workspaces')}
          </h2>
          <div aria-hidden className="mx-3 mb-1 h-px bg-border" />
          {addButton}
        </>
      ) : (
        <div className="flex h-8 items-center justify-between pr-1.5 pl-3">
          <h2 id="sidebar-workspaces" className="text-[11.5px] font-medium text-muted-foreground">
            {t('shell.nav.workspaces')}
          </h2>
          {addButton}
        </div>
      )}
      {creating && !collapsed && <CreateWorkspaceRow onDone={() => setCreating(false)} />}
      <ul>
        {visible.map((w) => (
          <li key={w.id}>
            <WorkspaceItem workspace={w} collapsed={collapsed} activeId={activeId} />
          </li>
        ))}
        {hidden > 0 && (
          <li>
            <MoreWorkspaces workspaces={all} hidden={hidden} collapsed={collapsed} activeId={activeId} />
          </li>
        )}
      </ul>
      {!collapsed && !workspaces.isPending && all.length === 0 && !creating && <p className="px-3 py-1 text-[12px] text-muted-foreground">{t('shell.noWorkspaces')}</p>}
    </section>
  );
}

/**
 * App sidebar for the root views. The logo is the collapse trigger; the width animates on pointer
 * toggles only (keyboard toggles are instant: craft · hover restraint, Emil · no motion on keys).
 */
export function Sidebar({ collapsed, instant, onToggle }: { collapsed: boolean; instant: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const activeProjects = useFilteredProjects('active');
  // Opening the creation row from the collapsed rail expands the sidebar first.
  const setCollapsed = (value: boolean) => value !== collapsed && onToggle();
  return (
    <aside
      id="app-sidebar"
      aria-label={t('shell.sidebar')}
      data-instant={instant || undefined}
      style={{ width: collapsed ? SIDEBAR_WIDTH.COLLAPSED : SIDEBAR_WIDTH.EXPANDED }}
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-surface transition-[width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] data-instant:transition-none motion-reduce:transition-none"
    >
      <div className={cn('flex h-12 shrink-0 items-center gap-2.5', collapsed ? 'justify-center' : 'px-3')}>
        <LogoToggle collapsed={collapsed} onToggle={onToggle} />
        {!collapsed && <span className="truncate text-[13px] font-semibold whitespace-nowrap">LaTeX Workspace</span>}
      </div>
      <SearchButton collapsed={collapsed} />
      <nav aria-label={t('shell.nav.main')} className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto py-1" onDoubleClick={() => collapsed && setCollapsed(false)}>
        <NavItem to="/projects" icon={FolderClosedIcon} label={t('shell.nav.projects')} collapsed={collapsed} count={activeProjects.data?.length} />
        <NavItem to="/library" icon={LibraryBigIcon} label={t('shell.nav.library')} collapsed={collapsed} />
        <WorkspacesSection collapsed={collapsed} />
      </nav>
      <nav aria-label={t('shell.sidebar')} className="shrink-0 border-t border-border py-1">
        <NavItem to="/archive" icon={ArchiveIcon} label={t('shell.nav.archive')} collapsed={collapsed} />
        <NavItem to="/trash" icon={Trash2Icon} label={t('shell.nav.trash')} collapsed={collapsed} />
        <NavItem to="/config" icon={Settings2Icon} label={t('shell.nav.config')} collapsed={collapsed} />
      </nav>
    </aside>
  );
}
