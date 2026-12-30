import { Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import {
  ArchiveIcon,
  ChevronDownIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FolderClosedIcon,
  FolderOpenIcon,
  LibraryBigIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  TelescopeIcon,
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
import { useFilteredProjects } from '@/features/projects/api';
import { PendingCount } from '@/features/research/components/StatusMark';
import { useResearchSummary } from '@/features/research/findings-api';
import { useCreateSpace, useDeleteSpace, useRenameSpace, useSpaces } from '@/features/spaces/api';
import type { Space } from '@/lib/api-contract';
import { formatNumber } from '@/lib/format';
import { usePersistentState } from '@/lib/use-persistent-state';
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

type ViewPath = '/projects' | '/library' | '/research' | '/archive' | '/trash' | '/config';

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

/** Pages of one project that belong to a view of the sidebar. */
const CHILD_PAGES: Partial<Record<ViewPath, RegExp>> = { '/projects': /^\/projects\/[^/]+\/settings$/, '/research': /^\/projects\/[^/]+\/research$/ };

function useIsCurrent(to: ViewPath) {
  return useRouterState({ select: (s) => s.location.pathname === to || !!CHILD_PAGES[to]?.test(s.location.pathname) });
}

function NavRow({ to, icon: Icon, label, collapsed, count }: { to: ViewPath; icon: LucideIcon; label: string; collapsed: boolean; count?: number }) {
  const { i18n } = useTranslation();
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
              <span aria-hidden className="text-[12px] tabular-nums">
                {formatNumber(count, i18n.language)}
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
            <kbd aria-hidden className="font-sans text-[11px]">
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

/** Square monogram for a space (the collapsed rail shows only this). */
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
        placeholder={t('shell.spaceName')}
        aria-label={t('shell.spaceName')}
        aria-invalid={!!error || undefined}
        className="h-7 w-full border border-input bg-background px-2 text-[13px] outline-none focus-visible:border-ring aria-invalid:border-destructive"
      />
      {error && <p className="pt-1 text-[11.5px] text-error">{error}</p>}
    </div>
  );
}

function SpaceRow({ space, activeId, onRename, onDelete }: { space: Space; activeId: string | null; onRename: (w: Space) => void; onDelete: (w: Space) => void }) {
  const { t, i18n } = useTranslation();
  const linkMenu = useLinkMenu();
  const setCreating = useCommandStore((s) => s.setCreatingSpace);
  const active = space.id === activeId;
  const entries = (): MenuEntry[] =>
    withSeparators([
      linkMenu('/spaces/$spaceId', { spaceId: space.id }),
      [
        // After the menu has returned focus to its trigger, so the field keeps it.
        { type: 'item', id: 'rename', label: t('shell.rename'), icon: PencilIcon, onSelect: () => window.setTimeout(() => onRename(space), 0) },
        { type: 'item', id: 'new', label: t('shell.newSpace'), icon: PlusIcon, onSelect: () => window.setTimeout(() => setCreating(true), 0) },
      ],
      [{ type: 'item', id: 'delete', label: t('shell.deleteSpace'), icon: Trash2Icon, destructive: true, onSelect: () => onDelete(space) }],
    ]);
  return (
    <RowContextMenu entries={entries}>
      <li className={cn(ROW, 'pr-1', active && CURRENT)}>
        <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} aria-current={active ? 'page' : undefined} className={cn('min-w-0 flex-1 truncate', FOCUS)}>
          {space.name}
        </Link>
        {/* Count, replaced by ••• on hover / focus; both stay in the DOM so the menu is reachable by keyboard. */}
        <span className="relative grid h-6 min-w-6 shrink-0 place-items-center">
          <span aria-hidden className="text-[12px] tabular-nums opacity-70 transition-opacity duration-150 ease-out group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[aria-expanded=true]]:opacity-0">
            {formatNumber(space.projectCount, i18n.language)}
          </span>
          <ActionsDropdown
            label={t('shell.spaceActions', { name: space.name })}
            entries={entries()}
            align="start"
            className={cn('absolute inset-0 grid place-items-center text-muted-foreground opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100 hover:text-foreground data-[state=open]:opacity-100', FOCUS)}
          />
        </span>
      </li>
    </RowContextMenu>
  );
}

/** Overflow list ("N more"): every space, searchable. */
function MoreSpaces({ spaces, hidden, collapsed, activeId }: { spaces: Space[]; hidden: number; collapsed: boolean; activeId: string | null }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const matches = spaces.filter((w) => w.name.toLowerCase().includes(query.trim().toLowerCase()));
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
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('shell.searchSpaces')} aria-label={t('shell.searchSpaces')} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" />
          </label>
          <p className="px-3 pt-2 pb-1 text-[11px] text-muted-foreground">{t('shell.allSpaces')}</p>
          <ul className="max-h-72 overflow-y-auto pb-1">
            {matches.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    void navigate({ to: '/spaces/$spaceId', params: { spaceId: w.id } });
                  }}
                  className={cn('flex h-8 w-full items-center gap-2 px-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none', w.id === activeId && 'font-medium')}
                >
                  <Monogram name={w.name} active={w.id === activeId} />
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{formatNumber(w.projectCount, i18n.language)}</span>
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

function SpacesSection({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const spaces = useSpaces();
  const create = useCreateSpace();
  const rename = useRenameSpace();
  const remove = useDeleteSpace();
  const max = useShellStore((s) => s.sidebarSpaces);
  const creating = useCommandStore((s) => s.creatingSpace);
  const setCreating = useCommandStore((s) => s.setCreatingSpace);
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Space | null>(null);
  const activeId = useRouterState({ select: (s) => /^\/spaces\/([^/]+)/.exec(s.location.pathname)?.[1] ?? null });
  const all = useMemo(() => spaces.data ?? [], [spaces.data]);
  const visible = useMemo(() => {
    const head = all.slice(0, max);
    // The open space is always reachable in one click, even when it lives in the overflow.
    const active = all.find((w) => w.id === activeId);
    if (active && !head.includes(active)) head[head.length - 1] = active;
    return head;
  }, [activeId, all, max]);
  const hidden = all.length - visible.length;

  const addButton = (
    <WithTooltip show={collapsed} label={t('shell.newSpace')}>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setCreating(true);
        }}
        aria-label={t('shell.newSpace')}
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
    <section aria-labelledby="sidebar-spaces">
      {collapsed ? (
        <>
          <h2 id="sidebar-spaces" className="sr-only">
            {t('shell.nav.spaces')}
          </h2>
          <div aria-hidden className="mx-3 my-2 h-px bg-border" />
          {addButton}
        </>
      ) : (
        <>
          <div aria-hidden className="mx-4 my-2 h-px bg-border" />
          <SectionHead id="sidebar-spaces" label={t('shell.nav.spaces')} open={open} onToggle={() => setOpen((o) => !o)} action={addButton} />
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
                void navigate({ to: '/spaces/$spaceId', params: { spaceId: w.id } });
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
                  <Link to="/spaces/$spaceId" params={{ spaceId: w.id }} aria-current={w.id === activeId ? 'page' : undefined} className={cn(ROW, 'w-9 justify-center px-0', w.id === activeId && CURRENT)}>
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
                  onSubmit={(name) => rename.mutate({ spaceId: w.id, name }, { onSuccess: () => setRenaming(null) })}
                />
              </li>
            ) : (
              <SpaceRow key={w.id} space={w} activeId={activeId} onRename={(x) => setRenaming(x.id)} onDelete={setDeleting} />
            ),
          )}
          {hidden > 0 && (
            <li>
              <MoreSpaces spaces={all} hidden={hidden} collapsed={collapsed} activeId={activeId} />
            </li>
          )}
        </ul>
      )}
      {!collapsed && open && !spaces.isPending && all.length === 0 && !creating && <p className="px-4 py-1 text-[12px] text-muted-foreground">{t('shell.noSpaces')}</p>}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('shell.deleteSpaceTitle', { name: deleting?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('shell.deleteSpaceDescription')}</AlertDialogDescription>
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
              {t('shell.deleteSpace')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/**
 * Research unfolds into the projects that have it, with what waits for review in each. Collapsed, or
 * before there is any, it is one row that leads to the project used last (/research).
 */
function ResearchRows({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const linkMenu = useLinkMenu();
  const projects = useFilteredProjects('active').data ?? [];
  const totals = new Map((useResearchSummary().data ?? []).map((x) => [x.projectId, x.pending]));
  const max = useShellStore((s) => s.sidebarSpaces);
  const [open, setOpen] = usePersistentState('sidebar.research', true);
  const [all, setAll] = useState(false);
  const activeId = useRouterState({ select: (s) => /^\/projects\/([^/]+)\/research$/.exec(s.location.pathname)?.[1] ?? null });
  // The open one is always listed, also before it has any research.
  const listed = projects.filter((p) => totals.has(p.id) || p.id === activeId);
  if (collapsed || listed.length === 0) return <NavRow to="/research" icon={TelescopeIcon} label={t('shell.nav.research')} collapsed={collapsed} />;
  const visible = all ? listed : listed.slice(0, max);
  const active = listed.find((p) => p.id === activeId);
  if (active && !visible.includes(active)) visible[visible.length - 1] = active;
  const hidden = listed.length - visible.length;
  return (
    <>
      <button type="button" aria-expanded={open} aria-controls="sidebar-research" onClick={() => setOpen(!open)} className={cn(ROW, 'w-[calc(100%-1rem)]', !open && active && CURRENT)}>
        <TelescopeIcon aria-hidden strokeWidth={STROKE} className={ICON} />
        <span className="min-w-0 flex-1 truncate text-left">{t('shell.nav.research')}</span>
        {!open && <PendingCount count={listed.reduce((n, p) => n + (totals.get(p.id) ?? 0), 0)} />}
        <ChevronDownIcon aria-hidden strokeWidth={STROKE} className={cn('size-3.5 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none', !open && '-rotate-90')} />
      </button>
      <ul id="sidebar-research" aria-label={t('shell.nav.research')} hidden={!open} className={cn('flex-col gap-px', open && 'flex')}>
        {visible.map((p) => (
          <RowContextMenu key={p.id} entries={() => linkMenu('/projects/$projectId/research', { projectId: p.id })}>
            <li>
              <Link to="/projects/$projectId/research" params={{ projectId: p.id }} aria-current={p.id === activeId ? 'page' : undefined} className={cn(ROW, 'w-[calc(100%-1rem)] pl-8', p.id === activeId && CURRENT)}>
                <span className="min-w-0 flex-1 truncate" title={p.displayName}>
                  {p.displayName}
                </span>
                <PendingCount count={totals.get(p.id) ?? 0} />
              </Link>
            </li>
          </RowContextMenu>
        ))}
        {(hidden > 0 || (all && listed.length > max)) && (
          <li>
            <button type="button" onClick={() => setAll(!all)} className={cn(ROW, 'w-[calc(100%-1rem)] pl-8')}>
              {all ? t('research.sidebar.less') : t('shell.more', { count: hidden })}
            </button>
          </li>
        )}
      </ul>
    </>
  );
}

/** Archive, trash and settings: labelled rows at the foot of the sidebar (counts when non-empty). */
function SystemRows({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const archived = useFilteredProjects('archived').data?.length;
  const trashed = useFilteredProjects('trashed').data?.length;
  return (
    <nav aria-label={t('shell.nav.system')} className={cn('flex shrink-0 flex-col gap-px border-t border-border py-2', collapsed && 'items-center')}>
      <NavRow to="/archive" icon={ArchiveIcon} label={t('shell.nav.archive')} collapsed={collapsed} count={archived || undefined} />
      <NavRow to="/trash" icon={Trash2Icon} label={t('shell.nav.trash')} collapsed={collapsed} count={trashed || undefined} />
      <NavRow to="/config" icon={SettingsIcon} label={t('shell.nav.config')} collapsed={collapsed} />
    </nav>
  );
}

/**
 * App sidebar for the root views: logo, search (⌘K command menu), views, spaces; at the foot,
 * archive / trash / settings rows. Version, server and notifications live in the status bar. Every
 * row has a right-click menu; spaces also have •••. The width animates on pointer toggles only.
 */
export function Sidebar({ collapsed, instant, onToggle }: { collapsed: boolean; instant: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const activeProjects = useFilteredProjects('active');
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
        <ResearchRows collapsed={collapsed} />
        <SpacesSection collapsed={collapsed} />
      </nav>
      <SystemRows collapsed={collapsed} />
    </aside>
  );
}
