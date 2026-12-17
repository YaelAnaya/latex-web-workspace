import { useNavigate, useRouterState } from '@tanstack/react-router';
import { FolderClosedIcon, SearchIcon, type LucideIcon } from 'lucide-react';
import { Dialog, VisuallyHidden } from 'radix-ui';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CreateProjectDialog } from '@/features/projects/components/CreateProjectDialog';
import { useFilteredProjects } from '@/features/projects/api';
import { useLatestArtifact } from '@/features/viewer/api';
import { PdfFirstPage } from '@/features/viewer/components/PdfFirstPage';
import { useFirstPage } from '@/features/viewer/use-first-page';
import { useWorkspaces } from '@/features/workspaces/api';
import type { Project, Workspace } from '@/lib/api-contract';
import { formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useCommandStore } from '@/stores/command-store';
import { useLayoutStore } from '@/stores/layout-store';
import { PRESET_ICONS, PRESET_ORDER } from '@/features/workspace/layout-presets';
import { ACTION_COMMANDS, fold, useRunCommand, VIEW_COMMANDS } from './commands';

/* ---------- model ---------- */

interface Item {
  id: string;
  label: string;
  icon: LucideIcon;
  run: () => void;
  project?: Project;
  workspace?: Workspace;
  keys?: string[];
  description?: string;
  /** Primary action (filled). */
  primary?: boolean;
}

interface Section {
  id: string;
  title: string;
  /** Column of the idle split layout. */
  col: 0 | 1;
  items: Item[];
}

type Pos = { sec: number; idx: number };

/** Up/down within a column (crossing sections); left/right jump between the two idle columns. */
function move(sections: Section[], pos: Pos, key: string): Pos {
  const cur = sections[pos.sec];
  if (!cur) return pos;
  const step = (dir: 1 | -1) => {
    for (let i = pos.sec + dir; i >= 0 && i < sections.length; i += dir) if (sections[i]!.col === cur.col && sections[i]!.items.length) return i;
    return -1;
  };
  switch (key) {
    case 'ArrowDown': {
      if (pos.idx + 1 < cur.items.length) return { sec: pos.sec, idx: pos.idx + 1 };
      const next = step(1);
      return next < 0 ? pos : { sec: next, idx: 0 };
    }
    case 'ArrowUp': {
      if (pos.idx > 0) return { sec: pos.sec, idx: pos.idx - 1 };
      const prev = step(-1);
      return prev < 0 ? pos : { sec: prev, idx: sections[prev]!.items.length - 1 };
    }
    case 'ArrowRight':
    case 'ArrowLeft': {
      const target = sections.findIndex((x) => x.col === (key === 'ArrowRight' ? 1 : 0) && x.items.length);
      return target < 0 || sections[target]!.col === cur.col ? pos : { sec: target, idx: 0 };
    }
    default:
      return pos;
  }
}

/* ---------- pieces ---------- */

function Keys({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-0.5', className)}>
      {keys.map((k) => (
        <kbd key={k} className="grid h-5 min-w-5 place-items-center border border-border bg-background px-1 font-sans text-[11px] text-muted-foreground">
          {k}
        </kbd>
      ))}
    </span>
  );
}

/** Build state of a project's latest PDF, in words with a dot (never colour alone). */
function useProjectStatus(projectId: string) {
  const { t } = useTranslation();
  const latest = useLatestArtifact(projectId);
  const artifact = latest.data?.artifact ?? null;
  const status = !latest.data ? 'none' : latest.data.stale ? 'stale' : 'fresh';
  const label = { none: t('command.statusNone'), stale: t('command.statusStale'), fresh: t('command.statusFresh') }[status];
  const dot = { none: 'bg-muted-foreground/40', stale: 'bg-warning', fresh: 'bg-success' }[status];
  return { artifact, build: latest.data?.build ?? null, label, dot, loading: latest.isPending };
}

function StatusLabel({ projectId }: { projectId: string }) {
  const s = useProjectStatus(projectId);
  if (s.loading) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
      <span aria-hidden className={cn('size-1.5 rounded-full', s.dot)} />
      {s.label}
    </span>
  );
}

function workspaceNames(project: Project, workspaces: Workspace[], fallback: string) {
  const names = workspaces.filter((w) => project.workspaceIds?.includes(w.id)).map((w) => w.name);
  return names.length ? names.join(', ') : fallback;
}

function ProjectRow({ project, workspaces, selected }: { project: Project; workspaces: Workspace[]; selected: boolean }) {
  const { t, i18n } = useTranslation();
  const status = useProjectStatus(project.id);
  const page = useFirstPage(project.id, status.artifact?.id);
  return (
    <div className={cn('flex h-14 items-center gap-3 px-2', selected && 'bg-muted')}>
      <PdfFirstPage page={page} alt="" className="h-11 w-auto shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{project.displayName}</p>
        <p className="truncate text-[12px] text-muted-foreground">
          {workspaceNames(project, workspaces, t('command.noWorkspace'))}
          {project.settings.rootTex && (
            <>
              {' · '}
              <span className="font-mono text-[11.5px]">{project.settings.rootTex}</span>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5">
        <span className="text-[12px] text-muted-foreground tabular-nums">{formatRelativeTime(project.lastOpenedAt, i18n.language)}</span>
        <StatusLabel projectId={project.id} />
      </div>
    </div>
  );
}

function ProjectDetail({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const status = useProjectStatus(project.id);
  const page = useFirstPage(project.id, status.artifact?.id);
  const finished = status.build?.finishedAt;
  return (
    <div className="flex gap-3">
      <PdfFirstPage page={page} alt={project.displayName} className="h-auto w-12 shrink-0" />
      <dl className="grid min-w-0 flex-1 grid-cols-[max-content_minmax(0,1fr)] content-start gap-x-2.5 gap-y-1 text-[12px] whitespace-nowrap [&_dd]:truncate">
        <dt className="text-muted-foreground">{t('command.engine')}</dt>
        <dd className="truncate">{t(`workspace.status.engine.${project.settings.engine}`)}</dd>
        <dt className="text-muted-foreground">{t('command.pages')}</dt>
        <dd className="tabular-nums">{page?.pages ?? '—'}</dd>
        <dt className="text-muted-foreground">{t('command.status')}</dt>
        <dd>
          <StatusLabel projectId={project.id} />
        </dd>
        {finished && (
          <>
            <dt className="text-muted-foreground">{t('command.lastBuild')}</dt>
            <dd className="truncate tabular-nums">{formatRelativeTime(finished, i18n.language)}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

/* ---------- menu ---------- */

function Body({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const runCommand = useRunCommand();
  const projects = useFilteredProjects('active').data;
  const workspaces = useWorkspaces().data;
  const [query, setQuery] = useState('');
  const [pos, setPos] = useState<Pos>({ sec: 0, idx: 0 });
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const searching = query.trim().length > 0;
  // Layout modes only mean something in the editor.
  const inEditor = useRouterState({ select: (s) => /^\/projects\/[^/]+$/.test(s.location.pathname) });

  const sections = useMemo<Section[]>(() => {
    const ws = workspaces ?? [];
    const projectItem = (p: Project): Item => ({ id: `p:${p.id}`, label: p.displayName, icon: FolderClosedIcon, project: p, run: () => void navigate({ to: '/projects/$projectId', params: { projectId: p.id } }) });
    const actions: Item[] = ACTION_COMMANDS.map((a, i) => ({ id: `a:${a.id}`, label: t(`command.${a.id}`), icon: a.icon, keys: a.keys, description: t(`command.${a.id}Description`), primary: i === 0, run: () => runCommand(a.id) }));
    if (!searching) {
      return [
        { id: 'recent', title: t('command.recent'), col: 0, items: (projects ?? []).slice(0, 4).map(projectItem) },
        { id: 'actions', title: t('command.actions'), col: 1, items: actions },
      ];
    }
    const q = fold(query.trim());
    const hit = (text: string) => fold(text).includes(q);
    const views: Item[] = VIEW_COMMANDS.map((v) => ({ id: `v:${v.id}`, label: t(`shell.nav.${v.id}`), icon: v.icon, keys: v.keys, description: t(`command.viewDescriptions.${v.id}`), run: () => runCommand(v.id) }));
    const layouts: Item[] = inEditor
      ? PRESET_ORDER.map((id, i) => ({
          id: `l:${id}`,
          label: t('command.layoutPreset', { name: t(`workspace.layout.presets.${id}`) }),
          icon: PRESET_ICONS[id],
          keys: ['⌃', String(i + 1)],
          run: () => useLayoutStore.getState().applyPreset(id),
        }))
      : [];
    const wsItems: Item[] = ws.map((w) => ({ id: `w:${w.id}`, label: w.name, icon: FolderClosedIcon, workspace: w, run: () => void navigate({ to: '/workspaces/$workspaceId', params: { workspaceId: w.id } }) }));
    return [
      { id: 'projects', title: t('command.projects'), col: 0 as const, items: (projects ?? []).filter((p) => hit(`${p.displayName} ${p.rootRelativePath} ${p.settings.rootTex ?? ''}`)).map(projectItem) },
      { id: 'workspaces', title: t('command.workspaces'), col: 0 as const, items: wsItems.filter((i) => hit(i.label)) },
      { id: 'views', title: t('command.goTo'), col: 0 as const, items: views.filter((i) => hit(i.label)) },
      { id: 'layout', title: t('workspace.layout.title'), col: 0 as const, items: layouts.filter((i) => hit(i.label)) },
      { id: 'actions', title: t('command.actions'), col: 0 as const, items: actions.filter((i) => hit(i.label)).map((i) => ({ ...i, primary: false })) },
    ].filter((s) => s.items.length);
  }, [projects, workspaces, searching, query, t, navigate, runCommand, inEditor]);

  const flat = sections.flatMap((s) => s.items);
  const active = sections[pos.sec]?.items[pos.idx] ?? flat[0] ?? null;
  const split = !searching;

  useEffect(() => {
    if (active) listRef.current?.querySelector(`[data-item="${CSS.escape(active.id)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const run = (item: Item | null) => {
    if (!item) return;
    onClose();
    item.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') return void (e.preventDefault(), run(active));
    // ← → cross the two idle columns; while searching they edit the text.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !split) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    setPos((p) => move(sections, p, e.key));
  };

  const ws = workspaces ?? [];
  const option = (item: Item, si: number, i: number, children: ReactNode) => {
    const selected = active?.id === item.id;
    return (
      <div key={item.id} id={`${listId}-${item.id}`} data-item={item.id} role="option" aria-selected={selected} onMouseMove={() => !selected && setPos({ sec: si, idx: i })} onClick={() => run(item)} className="cursor-default">
        {children}
      </div>
    );
  };
  const plainRow = (item: Item, selected: boolean) => (
    <div className={cn('flex h-9 items-center gap-2.5 px-2 text-[13px]', selected && 'bg-muted')}>
      <item.icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.workspace && <span className="text-[12px] text-muted-foreground tabular-nums">{t('command.projectCount', { count: item.workspace.projectCount })}</span>}
      {item.keys && selected && <Keys keys={item.keys} />}
    </div>
  );
  const actionRow = (item: Item, selected: boolean) => (
    <span
      className={cn(
        'flex h-9 items-center gap-2.5 px-2.5 text-[13px]',
        item.primary ? cn('bg-foreground text-background', selected && 'outline-2 outline-offset-2 outline-foreground/35 outline-solid') : selected ? 'bg-background ring-1 ring-border ring-inset' : 'text-foreground/90',
      )}
    >
      <item.icon aria-hidden strokeWidth={1.5} className={cn('size-4 shrink-0', item.primary ? 'opacity-80' : 'text-muted-foreground')} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.keys && !item.primary && <Keys keys={item.keys} className={cn('transition-opacity duration-150 ease-out', selected ? 'opacity-100' : 'opacity-0')} />}
    </span>
  );
  const section = (sec: Section, si: number, render: (item: Item, selected: boolean) => ReactNode, className?: string) => (
    <section key={sec.id} aria-label={sec.title} className={cn('p-3', className)}>
      <h3 className="mb-1.5 px-0.5 text-[11.5px] text-muted-foreground">{sec.title}</h3>
      <div className="flex flex-col gap-0.5">{sec.items.map((item, i) => option(item, si, i, render(item, active?.id === item.id)))}</div>
    </section>
  );

  let content: ReactNode;
  if (searching) {
    content = sections.length ? (
      sections.map((sec, si) => section(sec, si, (item, selected) => (item.project ? <ProjectRow project={item.project} workspaces={ws} selected={selected} /> : plainRow(item, selected)), 'pb-0 last:pb-3'))
    ) : (
      <p className="px-4 py-8 text-center text-[13px] text-muted-foreground">{t('command.noResults', { query })}</p>
    );
  } else {
    const recent = sections[0]!;
    const actions = sections[1]!;
    content = (
      <div className="grid h-full grid-cols-[1fr_15rem]">
        <div className="min-w-0 border-r border-border">
          {recent.items.length ? (
            section(recent, 0, (item, selected) => <ProjectRow project={item.project!} workspaces={ws} selected={selected} />)
          ) : (
            <p className="p-4 text-[13px] text-muted-foreground">{t('command.noRecent')}</p>
          )}
        </div>
        <div className="flex min-w-0 flex-col bg-surface">
          {section(actions, 1, actionRow)}
          <div aria-live="polite" className="mt-auto border-t border-border p-3">
            <p className="mb-2 truncate text-[11.5px] text-muted-foreground">{active?.project ? active.project.displayName : t('command.detail')}</p>
            {active?.project ? (
              <ProjectDetail project={active.project} />
            ) : active ? (
              <div className="text-[12px] text-pretty text-muted-foreground">
                {active.description}
                {active.keys && (
                  <span className="mt-2 flex items-center gap-1.5">
                    {t('command.shortcut')} <Keys keys={active.keys} />
                  </span>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <label className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <SearchIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
          aria-label={t('command.placeholder')}
          placeholder={t('command.placeholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPos({ sec: 0, idx: 0 });
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
        />
      </label>
      <div ref={listRef} id={listId} role="listbox" aria-label={t('command.results')} className="min-h-0 flex-1 overflow-y-auto">
        {content}
      </div>
      <div className="flex h-9 shrink-0 items-center gap-3 border-t border-border px-4 text-[12px] text-muted-foreground">
        <span>
          {split ? '↑↓←→' : '↑↓'} {t('command.move')}
        </span>
        <span>↵ {t('command.open')}</span>
        <span>esc {t('command.close')}</span>
      </div>
    </>
  );
}

/**
 * ⌘K command menu (chosen "Detalle"): recent projects on the left with their PDF and build state,
 * the two create actions on the right with a detail box for the selected item; typing searches
 * projects, workspaces, views and actions. No open/close animation: it is opened many times a day.
 */
export function CommandMenu() {
  const { t } = useTranslation();
  const open = useCommandStore((s) => s.open);
  const setOpen = useCommandStore((s) => s.setOpen);
  const newProjectOpen = useCommandStore((s) => s.newProjectOpen);
  const setNewProjectOpen = useCommandStore((s) => s.setNewProjectOpen);
  return (
    <>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/15" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed top-[14vh] left-1/2 z-50 flex h-[26rem] max-h-[80vh] w-[44rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col border border-border bg-popover text-popover-foreground shadow-[0_24px_48px_-16px_rgb(0_0_0/0.3),0_2px_6px_rgb(0_0_0/0.06)] outline-none"
          >
            <VisuallyHidden.Root>
              <Dialog.Title>{t('command.title')}</Dialog.Title>
            </VisuallyHidden.Root>
            <Body onClose={() => setOpen(false)} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <CreateProjectDialog open={newProjectOpen} onOpenChange={setNewProjectOpen} trigger={null} />
    </>
  );
}
