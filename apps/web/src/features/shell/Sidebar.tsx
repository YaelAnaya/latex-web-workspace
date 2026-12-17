import { Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderClosedIcon,
  FolderOpenIcon,
  LibraryBigIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  Trash2Icon,
  type LucideIcon,
} from 'lucide-react';
import { Popover } from 'radix-ui';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PliegoMark } from '@/components/app/brand/PliegoMark';
import { ActionsDropdown, RowContextMenu } from '@/components/app/menu/ActionMenu';
import { withSeparators, type MenuEntry } from '@/components/app/menu/menu-entries';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useFilteredProjects, useHealth } from '@/features/projects/api';
import { useProjectMenu } from '@/features/projects/use-project-menu';
import { useCreateWorkspace, useDeleteWorkspace, useRenameWorkspace, useWorkspaces } from '@/features/workspaces/api';
import type { Workspace } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { useCommandStore } from '@/stores/command-store';
import { useShellStore } from '@/stores/shell-store';

const SIDEBAR_WIDTH = { EXPANDED: 240, COLLAPSED: 52 } as const;
const STROKE = 1.5;
const ICON = 'size-4 shrink-0';
const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring';
/** Tonal rows (no borders): hover and current state are shades of the foreground. */
const ROW = cn('group relative mx-2 flex h-7 items-center gap-2 px-2 text-[13px] text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground data-[state=open]:bg-foreground/[0.05] data-[state=open]:text-foreground', FOCUS);
const CURRENT = 'bg-foreground/[0.06] text-foreground hover:bg-foreground/[0.06]';

type ViewPath = '/projects' | '/library' | '/archive' | '/trash' | '/config';

function WithTooltip({ show, label, side = 'right', children }: { show: boolean; label: string; side?: 'right' | 'top'; children: React.ReactElement }) {
  if (!show) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Open / open in a new tab: the right-click menu of a navigation row. */
function useLinkMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  return (to: string, params?: Record<string, string>): MenuEntry[] => [
    { type: 'item', id: 'open', label: t('views.actions.open'), icon: FolderOpenIcon, onSelect: () => void navigate({ to, params } as never) },
    { type: 'item', id: 'tab', label: t('shell.openInNewTab'), icon: ExternalLinkIcon, onSelect: () => window.open(router.buildLocation({ to, params } as never).href, '_blank', 'noopener') },
  ];
}

function useIsCurrent(to: ViewPath) {
  return useRouterState({ select: (s) => s.location.pathname === to || (to === '/projects' && /^\/projects\/[^/]+\/settings$/.test(s.location.pathname)) });
}

function NavRow({ to, icon: Icon, label, collapsed, count }: { to: ViewPath; icon: LucideIcon; label: string; collapsed: boolean; count?: number }) {
  const current = useIsCurrent(to);
  const menu = useLinkMenu();
  return (
    <RowContextMenu entries={() => menu(to)}>
      <span className="block">
        <WithTooltip show={collapsed} label={label}>
          <Link to={to} aria-current={current ? 'page' : undefined} className={cn(ROW, collapsed ? 'w-9 justify-center px-0' : 'w-[calc(100%-1rem)]', current && CURRENT)}>
            <Icon aria-hidden strokeWidth={STROKE} className={ICON} />
            <span className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>{label}</span>
            {!collapsed && count !== undefined && (
              <span aria-hidden className="text-[12px] tabular-nums opacity-70">
                {count}
              </span>
            )}
          </Link>
        </WithTooltip>
      </span>
    </RowContextMenu>
  );
}

/** Opens the ⌘K command menu. */
function SearchRow({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const open = useCommandStore((s) => s.open);
  const setOpen = useCommandStore((s) => s.setOpen);
  return (
    <WithTooltip show={collapsed} label={`${t('shell.search')} ⌘K`}>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={collapsed ? t('shell.search') : undefined} className={cn(ROW, collapsed ? 'w-9 justify-center px-0' : 'w-[calc(100%-1rem)]', open && CURRENT)}>
        <SearchIcon aria-hidden strokeWidth={STROKE} className={ICON} />
        {!collapsed && (
          <>
            <span className="flex-1 text-left">{t('shell.search')}</span>
            <kbd aria-hidden className="font-sans text-[11px] opacity-80">
              ⌘K
            </kbd>
          </>
        )}
      </button>
    </WithTooltip>
  );
}

function SectionHead({ id, label, open, onToggle, action }: { id: string; label: string; open: boolean; onToggle: () => void; action?: ReactNode }) {
  return (
    <div className="group/head mx-2 flex h-7 items-center pr-1 pl-2">
      <h2 id={id} className="flex-1">
        <button type="button" aria-expanded={open} onClick={onToggle} className={cn('flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground', FOCUS)}>
          {label}
          <ChevronDownIcon aria-hidden strokeWidth={STROKE} className={cn('size-3.5 transition-transform duration-150 ease-out', !open && '-rotate-90')} />
        </button>
      </h2>
      {action}
    </div>
  );
}

/** Square monogram for a workspace (the collapsed rail shows only this). */
function Monogram({ name, active }: { name: string; active: boolean }) {
  return (
    <span aria-hidden className={cn('grid size-5 shrink-0 place-items-center text-[10px] font-semibold uppercase', active ? 'bg-foreground text-background' : 'bg-background text-foreground ring-1 ring-border ring-inset')}>
      {[...name.trim()][0] ?? '·'}
    </span>
  );
}

/** Inline name field (create and rename): Enter saves, Escape cancels. */
function NameField({ initial, pending, error, onSubmit, onCancel }: { initial: string; pending: boolean; error: string | null; onSubmit: (name: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  return (
    <div className="mx-2 px-0.5 py-0.5">
      <input
        autoFocus
        value={name}
        maxLength={80}
        disabled={pending}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') return onCancel();
          if (e.key !== 'Enter') return;
          if (name.trim() && name.trim() !== initial) onSubmit(name.trim());
          else onCancel();
        }}
        onBlur={() => {
          if (pending) return;
          if (name.trim() && name.trim() !== initial) onSubmit(name.trim());
          else onCancel();
        }}
        placeholder={t('shell.workspaceName')}
        aria-label={t('shell.workspaceName')}
        aria-invalid={!!error || undefined}
        className="h-7 w-full border border-input bg-background px-2 text-[13px] outline-none focus-visible:border-ring aria-invalid:border-destructive"
      />
      {error && <p className="pt-1 text-[11.5px] text-error">{error}</p>}
    </div>
  );
}

function WorkspaceRow({ workspace, activeId, onRename, onDelete }: { workspace: Workspace; activeId: string | null; onRename: (w: Workspace) => void; onDelete: (w: Workspace) => void }) {
  const { t } = useTranslation();
  const linkMenu = useLinkMenu();
  const setCreating = useCommandStore((s) => s.setCreatingWorkspace);
  const active = workspace.id === activeId;
  const entries = (): MenuEntry[] =>
    withSeparators([
      linkMenu('/workspaces/$workspaceId', { workspaceId: workspace.id }),
      [
        // After the menu has returned focus to its trigger, so the field keeps it.
        { type: 'item', id: 'rename', label: t('shell.rename'), icon: PencilIcon, onSelect: () => window.setTimeout(() => onRename(workspace), 0) },
        { type: 'item', id: 'new', label: t('shell.newWorkspace'), icon: PlusIcon, onSelect: () => window.setTimeout(() => setCreating(true), 0) },
      ],
      [{ type: 'item', id: 'delete', label: t('shell.deleteWorkspace'), icon: Trash2Icon, destructive: true, onSelect: () => onDelete(workspace) }],
    ]);
  return (
    <RowContextMenu entries={entries}>
      <li className={cn(ROW, 'pr-1', active && CURRENT)}>
        <Link to="/workspaces/$workspaceId" params={{ workspaceId: workspace.id }} aria-current={active ? 'page' : undefined} className={cn('min-w-0 flex-1 truncate', FOCUS)}>
          {workspace.name}
        </Link>
        {/* Count, replaced by ••• on hover / focus; both stay in the DOM so the menu is reachable by keyboard. */}
        <span className="relative grid size-6 shrink-0 place-items-center">
          <span aria-hidden className="text-[12px] tabular-nums opacity-70 transition-opacity duration-150 ease-out group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[aria-expanded=true]]:opacity-0">
            {workspace.projectCount}
          </span>
          <ActionsDropdown
            label={t('shell.workspaceActions', { name: workspace.name })}
            entries={entries()}
            align="start"
            className={cn('absolute inset-0 grid place-items-center text-muted-foreground opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100 hover:text-foreground data-[state=open]:opacity-100', FOCUS)}
          />
        </span>
      </li>
    </RowContextMenu>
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
      <WithTooltip show={collapsed} label={label}>
        <Popover.Trigger className={cn(ROW, collapsed ? 'w-9 justify-center px-0' : 'w-[calc(100%-1rem)]')} aria-label={collapsed ? label : undefined}>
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

function WorkspacesSection({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const workspaces = useWorkspaces();
  const create = useCreateWorkspace();
  const rename = useRenameWorkspace();
  const remove = useDeleteWorkspace();
  const max = useShellStore((s) => s.sidebarWorkspaces);
  const creating = useCommandStore((s) => s.creatingWorkspace);
  const setCreating = useCommandStore((s) => s.setCreatingWorkspace);
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Workspace | null>(null);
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
    <WithTooltip show={collapsed} label={t('shell.newWorkspace')}>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setCreating(true);
        }}
        aria-label={t('shell.newWorkspace')}
        className={cn(
          'grid shrink-0 place-items-center text-muted-foreground transition-[opacity,transform] duration-150 ease-out hover:text-foreground active:scale-[0.96]',
          FOCUS,
          collapsed ? 'mx-2 h-7 w-9 hover:bg-foreground/[0.04]' : 'size-6 opacity-0 group-focus-within/head:opacity-100 group-hover/head:opacity-100 focus-visible:opacity-100',
        )}
      >
        <PlusIcon aria-hidden strokeWidth={STROKE} className="size-4" />
      </button>
    </WithTooltip>
  );

  return (
    <section aria-labelledby="sidebar-workspaces">
      {collapsed ? (
        <>
          <h2 id="sidebar-workspaces" className="sr-only">
            {t('shell.nav.workspaces')}
          </h2>
          <div aria-hidden className="mx-3 my-2 h-px bg-border" />
          {addButton}
        </>
      ) : (
        <>
          <div aria-hidden className="mx-4 my-2 h-px bg-border" />
          <SectionHead id="sidebar-workspaces" label={t('shell.nav.workspaces')} open={open} onToggle={() => setOpen((o) => !o)} action={addButton} />
        </>
      )}
      {creating && !collapsed && (
        <NameField
          initial=""
          pending={create.isPending}
          error={create.isError ? errorMessage(create.error) : null}
          onCancel={() => {
            create.reset();
            setCreating(false);
          }}
          onSubmit={(name) =>
            create.mutate(name, {
              onSuccess: (w) => {
                setCreating(false);
                void navigate({ to: '/workspaces/$workspaceId', params: { workspaceId: w.id } });
              },
            })
          }
        />
      )}
      {(open || collapsed) && (
        <ul className="flex flex-col gap-px">
          {visible.map((w) =>
            collapsed ? (
              <li key={w.id}>
                <WithTooltip show label={w.name}>
                  <Link to="/workspaces/$workspaceId" params={{ workspaceId: w.id }} aria-current={w.id === activeId ? 'page' : undefined} className={cn(ROW, 'w-9 justify-center px-0', w.id === activeId && CURRENT)}>
                    <Monogram name={w.name} active={w.id === activeId} />
                    <span className="sr-only">{w.name}</span>
                  </Link>
                </WithTooltip>
              </li>
            ) : renaming === w.id ? (
              <li key={w.id}>
                <NameField
                  initial={w.name}
                  pending={rename.isPending}
                  error={rename.isError ? errorMessage(rename.error) : null}
                  onCancel={() => {
                    rename.reset();
                    setRenaming(null);
                  }}
                  onSubmit={(name) => rename.mutate({ workspaceId: w.id, name }, { onSuccess: () => setRenaming(null) })}
                />
              </li>
            ) : (
              <WorkspaceRow key={w.id} workspace={w} activeId={activeId} onRename={(x) => setRenaming(x.id)} onDelete={setDeleting} />
            ),
          )}
          {hidden > 0 && (
            <li>
              <MoreWorkspaces workspaces={all} hidden={hidden} collapsed={collapsed} activeId={activeId} />
            </li>
          )}
        </ul>
      )}
      {!collapsed && open && !workspaces.isPending && all.length === 0 && !creating && <p className="px-4 py-1 text-[12px] text-muted-foreground">{t('shell.noWorkspaces')}</p>}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('shell.deleteWorkspaceTitle', { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('shell.deleteWorkspaceDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (!deleting) return;
                remove.mutate(deleting.id, { onSuccess: () => activeId === deleting.id && void navigate({ to: '/projects' }) });
                setDeleting(null);
              }}
            >
              {t('shell.deleteWorkspace')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** "Recent": last opened projects with their date, each with the project row's menu. */
function RecentSection() {
  const { t, i18n } = useTranslation();
  const projects = useFilteredProjects('active');
  const menu = useProjectMenu({ mode: 'active' });
  const currentId = useRouterState({ select: (s) => /^\/projects\/([^/]+)$/.exec(s.location.pathname)?.[1] ?? null });
  const [open, setOpen] = useState(true);
  const recent = (projects.data ?? []).slice(0, 4);
  const day = new Intl.DateTimeFormat(i18n.language, { day: '2-digit', month: '2-digit' });
  if (!recent.length) return null;
  return (
    <section aria-labelledby="sidebar-recent" className="shrink-0 border-t border-border py-1">
      <SectionHead id="sidebar-recent" label={t('shell.recent')} open={open} onToggle={() => setOpen((o) => !o)} />
      {open && (
        <ul className="flex flex-col gap-px">
          {recent.map((p) => (
            <RowContextMenu key={p.id} entries={() => menu(p)}>
              <li>
                <Link to="/projects/$projectId" params={{ projectId: p.id }} aria-current={p.id === currentId ? 'page' : undefined} className={cn(ROW, 'w-[calc(100%-1rem)]', p.id === currentId && CURRENT)}>
                  <FileTextIcon aria-hidden strokeWidth={STROKE} className={ICON} />
                  <span className="min-w-0 flex-1 truncate">{p.displayName}</span>
                  <time dateTime={p.lastOpenedAt} className="text-[12px] tabular-nums opacity-80">
                    {day.format(Date.parse(p.lastOpenedAt))}
                  </time>
                </Link>
              </li>
            </RowContextMenu>
          ))}
          <li>
            <Link to="/projects" className={cn(ROW, 'w-[calc(100%-1rem)] text-foreground')}>
              <ArrowUpRightIcon aria-hidden strokeWidth={STROKE} className={ICON} />
              <span className="flex-1">{t('shell.allProjects')}</span>
            </Link>
          </li>
        </ul>
      )}
    </section>
  );
}

function FooterLink({ to, icon: Icon, label, collapsed }: { to: ViewPath; icon: LucideIcon; label: string; collapsed: boolean }) {
  const current = useIsCurrent(to);
  const menu = useLinkMenu();
  return (
    <RowContextMenu entries={() => menu(to)}>
      <span className="inline-grid">
        <WithTooltip show label={label} side={collapsed ? 'right' : 'top'}>
          <Link
            to={to}
            aria-label={label}
            aria-current={current ? 'page' : undefined}
            className={cn('grid size-8 place-items-center transition-transform duration-150 ease-out active:scale-[0.96]', FOCUS, current ? 'bg-foreground/[0.06] text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground')}
          >
            <Icon aria-hidden strokeWidth={STROKE} className={ICON} />
          </Link>
        </WithTooltip>
      </span>
    </RowContextMenu>
  );
}

/**
 * App sidebar for the root views (chosen "Gris + Destacado"): logo, search (⌘K command menu),
 * views, workspaces; at the bottom, recent projects and the archive / trash / settings icons. Every
 * row has a right-click menu; workspaces also have •••. The width animates on pointer toggles only.
 */
export function Sidebar({ collapsed, instant, onToggle }: { collapsed: boolean; instant: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const activeProjects = useFilteredProjects('active');
  const version = useHealth().data?.version;
  const toggleLabel = collapsed ? t('shell.expand') : t('shell.collapse');
  const ToggleIcon = collapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon;
  const toggle = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          aria-controls="app-sidebar"
          className={cn('grid size-7 shrink-0 place-items-center transition-transform duration-150 ease-out active:scale-[0.96]', FOCUS, collapsed ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground')}
        >
          <ToggleIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent side={collapsed ? 'right' : 'bottom'}>{toggleLabel}</TooltipContent>
    </Tooltip>
  );

  return (
    <aside
      id="app-sidebar"
      aria-label={t('shell.sidebar')}
      data-instant={instant || undefined}
      style={{ width: collapsed ? SIDEBAR_WIDTH.COLLAPSED : SIDEBAR_WIDTH.EXPANDED }}
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-surface transition-[width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] data-instant:transition-none motion-reduce:transition-none"
    >
      <div className={cn('flex h-12 shrink-0 items-center gap-2', collapsed ? 'justify-center' : 'px-3')}>
        {collapsed ? (
          toggle
        ) : (
          <>
            <PliegoMark className="size-7 text-foreground" />
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-[-0.01em] whitespace-nowrap">{t('app.name')}</span>
            {toggle}
          </>
        )}
      </div>
      <nav aria-label={t('shell.nav.main')} className={cn('flex min-h-0 flex-1 flex-col gap-px overflow-x-hidden overflow-y-auto pb-2', collapsed && 'items-center')}>
        <SearchRow collapsed={collapsed} />
        <NavRow to="/projects" icon={FolderClosedIcon} label={t('shell.nav.projects')} collapsed={collapsed} count={activeProjects.data?.length} />
        <NavRow to="/library" icon={LibraryBigIcon} label={t('shell.nav.library')} collapsed={collapsed} />
        <WorkspacesSection collapsed={collapsed} />
      </nav>
      {!collapsed && <RecentSection />}
      <nav aria-label={t('shell.sidebar')} className={cn('flex shrink-0 items-center gap-1 border-t border-border', collapsed ? 'flex-col py-2' : 'h-12 px-2')}>
        {!collapsed && <span className="min-w-0 flex-1 truncate px-1 text-[12px] text-muted-foreground">{version ? t('shell.version', { version }) : ''}</span>}
        <FooterLink to="/archive" icon={ArchiveIcon} label={t('shell.nav.archive')} collapsed={collapsed} />
        <FooterLink to="/trash" icon={Trash2Icon} label={t('shell.nav.trash')} collapsed={collapsed} />
        <FooterLink to="/config" icon={Settings2Icon} label={t('shell.nav.config')} collapsed={collapsed} />
      </nav>
    </aside>
  );
}
