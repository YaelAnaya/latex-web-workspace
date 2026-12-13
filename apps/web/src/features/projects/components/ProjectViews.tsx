import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CalendarClockIcon,
  CheckIcon,
  CogIcon,
  EllipsisIcon,
  FileCode2Icon,
  FolderClosedIcon,
  FolderInputIcon,
  FolderMinusIcon,
  FolderTreeIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UndoIcon,
  ZapIcon,
} from 'lucide-react';
import type { ProjectViewMode } from './use-project-table';
import { useTranslation } from 'react-i18next';
import { DataTable, type DataColumn } from '@/components/app/DataTable';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toolbarButton } from '@/features/shell/ViewHeader';
import { useWorkspaceMembership, useWorkspaces } from '@/features/workspaces/api';
import type { Project, Workspace } from '@/lib/api-contract';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useProjectLifecycle, useUnregisterProjects } from '../api';

export type { ProjectSortKey, ProjectViewMode } from './use-project-table';

const ENGINE_LABEL: Record<string, string> = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };
const STROKE = 1.5;

function WorkspaceTags({ ids, workspaces }: { ids: readonly string[]; workspaces: readonly Workspace[] }) {
  const names = ids.map((id) => workspaces.find((w) => w.id === id)?.name).filter((n): n is string => !!n);
  if (!names.length) return <span className="text-muted-foreground">—</span>;
  const shown = names.slice(0, 2);
  const rest = names.length - shown.length;
  // One line per row: the first two tags, then "+N" (the full list is in the title).
  return (
    <span className="flex w-40 min-w-0 items-center gap-1 overflow-hidden" title={names.join(', ')}>
      {shown.map((n) => (
        <span key={n} className="max-w-32 shrink truncate bg-primary/[0.07] px-1.5 py-0.5 text-[12px] whitespace-nowrap text-primary ring-1 ring-primary/20 ring-inset">
          {n}
        </span>
      ))}
      {rest > 0 && <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">+{rest}</span>}
    </span>
  );
}

function When({ iso }: { iso: string | null | undefined }) {
  const { i18n } = useTranslation();
  if (!iso) return <span className="text-muted-foreground">—</span>;
  return (
    <time dateTime={iso} title={formatDateTime(iso, i18n.language)} className="whitespace-nowrap text-muted-foreground tabular-nums">
      {formatRelativeTime(iso, i18n.language)}
    </time>
  );
}

/** Columns per view. The name cell is a real link (keyboard, a11y, open in new tab). */
function useColumns(mode: ProjectViewMode): DataColumn<Project>[] {
  const { t } = useTranslation();
  const workspaces = useWorkspaces().data ?? [];
  const name: DataColumn<Project> = {
    id: 'name',
    header: t('views.columns.name'),
    icon: FolderClosedIcon,
    cell: (p) => (
      <span className="flex w-48 min-w-0 items-center gap-2">
        <Link to="/projects/$projectId" params={{ projectId: p.id }} className="truncate font-medium hover:underline focus-visible:underline">
          {p.displayName}
        </Link>
        {!p.rootAvailable && (
          <span title={t('views.values.missing')} className="shrink-0 text-warning">
            <TriangleAlertIcon aria-label={t('views.values.missing')} strokeWidth={STROKE} className="size-3.5" />
          </span>
        )}
      </span>
    ),
  };
  const path: DataColumn<Project> = {
    id: 'path',
    header: t('views.columns.path'),
    icon: FolderTreeIcon,
    cell: (p) => (
      <span className="block w-32 truncate font-mono text-[12px] text-muted-foreground" title={p.rootRelativePath}>
        {p.rootRelativePath}
      </span>
    ),
  };
  if (mode === 'archived' || mode === 'trashed') {
    const key = mode === 'archived' ? 'archivedAt' : 'trashedAt';
    return [
      name,
      path,
      { id: 'workspaces', header: t('views.columns.workspaces'), icon: FolderInputIcon, cell: (p) => <WorkspaceTags ids={p.workspaceIds ?? []} workspaces={workspaces} /> },
      { id: key, header: t(`views.columns.${key}`), icon: CalendarClockIcon, align: 'right', className: 'w-44', cell: (p) => <When iso={p[key]} /> },
      { id: 'lastOpened', header: t('views.columns.lastOpened'), icon: CalendarClockIcon, align: 'right', className: 'w-40', cell: (p) => <When iso={p.lastOpenedAt} /> },
    ];
  }
  return [
    name,
    { id: 'workspaces', header: t('views.columns.workspaces'), icon: FolderInputIcon, cell: (p) => <WorkspaceTags ids={p.workspaceIds ?? []} workspaces={workspaces} /> },
    path,
    { id: 'engine', header: t('views.columns.engine'), icon: CogIcon, className: 'w-28', cell: (p) => ENGINE_LABEL[p.settings.engine] ?? p.settings.engine },
    { id: 'rootTex', header: t('views.columns.rootTex'), icon: FileCode2Icon, className: 'w-36', cell: (p) => <span className="font-mono text-[12px]">{p.settings.rootTex ?? '—'}</span> },
    {
      id: 'autoBuild',
      header: t('views.columns.autoBuild'),
      icon: ZapIcon,
      className: 'w-32',
      cell: (p) => <span className={p.settings.autoBuild ? '' : 'text-muted-foreground'}>{p.settings.autoBuild ? t('views.values.on') : t('views.values.off')}</span>,
    },
    {
      id: 'trust',
      header: t('views.columns.trust'),
      icon: ShieldCheckIcon,
      className: 'w-32',
      cell: (p) => (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span aria-hidden className={cn('size-1.5 rounded-full', p.trusted ? 'bg-success' : 'bg-warning')} />
          {p.trusted ? t('views.values.trusted') : t('views.values.untrusted')}
        </span>
      ),
    },
    { id: 'lastOpened', header: t('views.columns.lastOpened'), icon: CalendarClockIcon, align: 'right', className: 'w-36', cell: (p) => <When iso={p.lastOpenedAt} /> },
  ];
}

function MembershipItems({ projects }: { projects: readonly Project[] }) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces().data ?? [];
  const membership = useWorkspaceMembership();
  if (!workspaces.length) return <DropdownMenuItem disabled>{t('shell.noWorkspaces')}</DropdownMenuItem>;
  return workspaces.map((w) => {
    const all = projects.every((p) => p.workspaceIds?.includes(w.id));
    return (
      <DropdownMenuItem
        key={w.id}
        onSelect={(e) => {
          e.preventDefault();
          membership.mutate({ workspaceId: w.id, projectIds: projects.map((p) => p.id), member: !all });
        }}
      >
        <CheckIcon aria-hidden className={cn('size-3.5', !all && 'invisible')} />
        <span className="truncate">{w.name}</span>
      </DropdownMenuItem>
    );
  });
}

/** Confirmation for "delete permanently" (unregister only; files stay on disk). */
export function ConfirmUnregister({ projects, onClose }: { projects: Project[] | null; onClose: () => void }) {
  const { t } = useTranslation();
  const unregister = useUnregisterProjects();
  const count = projects?.length ?? 0;
  return (
    <AlertDialog open={!!projects} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('views.trash.confirmTitle', { count })}</AlertDialogTitle>
          <AlertDialogDescription>{t('views.trash.confirmDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => projects && unregister.mutate(projects.map((p) => p.id), { onSettled: onClose })}>
            {t('views.actions.deletePermanently')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RowActions({ project, mode, workspaceId, onDelete }: { project: Project; mode: ProjectViewMode; workspaceId?: string; onDelete: (p: Project[]) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const lifecycle = useProjectLifecycle();
  const membership = useWorkspaceMembership();
  const ids = [project.id];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('views.rowActions', { name: project.displayName })} className={cn(toolbarButton, 'size-8 justify-center px-0')}>
        <EllipsisIcon aria-hidden strokeWidth={STROKE} className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {mode === 'trashed' ? (
          <>
            <DropdownMenuItem onSelect={() => lifecycle.mutate({ projectIds: ids, change: 'trash', value: false })}>
              <UndoIcon aria-hidden />
              {t('views.actions.restore')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete([project])}>
              <Trash2Icon aria-hidden />
              {t('views.actions.deletePermanently')}
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem onSelect={() => void navigate({ to: '/projects/$projectId', params: { projectId: project.id } })}>
              <FolderClosedIcon aria-hidden />
              {t('views.actions.open')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void navigate({ to: '/projects/$projectId/settings', params: { projectId: project.id } })}>
              <CogIcon aria-hidden />
              {t('views.actions.settings')}
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <FolderInputIcon aria-hidden />
                {t('views.actions.workspaces')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-52">
                <MembershipItems projects={[project]} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {mode === 'workspace' && workspaceId && (
              <DropdownMenuItem onSelect={() => membership.mutate({ workspaceId, projectIds: ids, member: false })}>
                <FolderMinusIcon aria-hidden />
                {t('views.actions.removeFromWorkspace')}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {mode === 'archived' ? (
              <DropdownMenuItem onSelect={() => lifecycle.mutate({ projectIds: ids, change: 'archive', value: false })}>
                <ArchiveRestoreIcon aria-hidden />
                {t('views.actions.unarchive')}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => lifecycle.mutate({ projectIds: ids, change: 'archive', value: true })}>
                <ArchiveIcon aria-hidden />
                {t('views.actions.archive')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem variant="destructive" onSelect={() => lifecycle.mutate({ projectIds: ids, change: 'trash', value: true })}>
              <Trash2Icon aria-hidden />
              {t('views.actions.trash')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Actions for the selected rows, shown in the toolbar's selection bar. */
export function ProjectBulkActions({ mode, selected, workspaceId, onDone, onDelete }: { mode: ProjectViewMode; selected: Project[]; workspaceId?: string; onDone: () => void; onDelete: (p: Project[]) => void }) {
  const { t } = useTranslation();
  const lifecycle = useProjectLifecycle();
  const membership = useWorkspaceMembership();
  const ids = selected.map((p) => p.id);
  const run = (change: 'archive' | 'trash', value: boolean) => lifecycle.mutate({ projectIds: ids, change, value }, { onSuccess: onDone });
  const busy = lifecycle.isPending || membership.isPending;
  if (mode === 'trashed') {
    return (
      <>
        <button type="button" disabled={busy} onClick={() => run('trash', false)} className={toolbarButton}>
          <UndoIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('views.actions.restore')}
        </button>
        <button type="button" disabled={busy} onClick={() => onDelete(selected)} className={cn(toolbarButton, 'text-error hover:text-error')}>
          <Trash2Icon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('views.actions.deletePermanently')}
        </button>
      </>
    );
  }
  return (
    <>
      {mode !== 'archived' && (
        <DropdownMenu>
          <DropdownMenuTrigger disabled={busy} className={toolbarButton}>
            <FolderInputIcon aria-hidden strokeWidth={STROKE} className="size-4" />
            {t('views.actions.addToWorkspace')}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            <MembershipItems projects={selected} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {mode === 'workspace' && workspaceId && (
        <button type="button" disabled={busy} onClick={() => membership.mutate({ workspaceId, projectIds: ids, member: false }, { onSuccess: onDone })} className={toolbarButton}>
          <FolderMinusIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('views.actions.removeFromWorkspace')}
        </button>
      )}
      {mode === 'archived' ? (
        <button type="button" disabled={busy} onClick={() => run('archive', false)} className={toolbarButton}>
          <ArchiveRestoreIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('views.actions.unarchive')}
        </button>
      ) : (
        <button type="button" disabled={busy} onClick={() => run('archive', true)} className={toolbarButton}>
          <ArchiveIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('views.actions.archive')}
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => run('trash', true)} className={cn(toolbarButton, 'text-error hover:text-error')}>
        <Trash2Icon aria-hidden strokeWidth={STROKE} className="size-4" />
        {t('views.actions.trash')}
      </button>
    </>
  );
}

export function ProjectsTable({
  mode,
  rows,
  loading,
  selection,
  onSelectionChange,
  workspaceId,
  footer,
  empty,
  onDelete,
}: {
  mode: ProjectViewMode;
  rows: readonly Project[];
  loading: boolean;
  selection: ReadonlySet<string>;
  onSelectionChange: (next: Set<string>) => void;
  workspaceId?: string;
  footer?: React.ReactNode;
  empty: React.ReactNode;
  onDelete: (p: Project[]) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const columns = useColumns(mode);
  return (
    <DataTable
      ariaLabel={t(mode === 'archived' ? 'views.archive.title' : mode === 'trashed' ? 'views.trash.title' : 'views.projects.title')}
      rows={rows}
      columns={columns}
      getRowId={(p) => p.id}
      getRowLabel={(p) => p.displayName}
      onOpen={mode === 'trashed' ? undefined : (p) => void navigate({ to: '/projects/$projectId', params: { projectId: p.id } })}
      selection={selection}
      onSelectionChange={onSelectionChange}
      rowActions={(p) => <RowActions project={p} mode={mode} workspaceId={workspaceId} onDelete={onDelete} />}
      footer={footer}
      empty={empty}
      loading={loading}
    />
  );
}
