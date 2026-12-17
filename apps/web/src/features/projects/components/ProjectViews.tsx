import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CalendarClockIcon,
  CheckIcon,
  CogIcon,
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
import { DataTable, type DataColumn, type DataTableEmpty } from '@/components/app/DataTable';
import { ActionsDropdown } from '@/components/app/menu/ActionMenu';
import { useProjectMenu } from '../use-project-menu';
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
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toolbarButton } from '@/features/shell/ViewHeader';
import { useMoveProjects, useWorkspaces } from '@/features/workspaces/api';
import type { Project, Workspace } from '@/lib/api-contract';
import { MiddleTruncate } from '@/components/app/MiddleTruncate';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useProjectLifecycle, useUnregisterProjects } from '../api';

export type { ProjectSortKey, ProjectViewMode } from './use-project-table';

const ENGINE_LABEL: Record<string, string> = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };
const STROKE = 1.5;

/** The project's workspace (at most one, ADR-0007) as a link, or "—". */
function WorkspaceCell({ id, workspaces }: { id: string | null | undefined; workspaces: readonly Workspace[] }) {
  const workspace = id ? workspaces.find((w) => w.id === id) : undefined;
  if (!workspace) return <span className="text-muted-foreground">—</span>;
  return (
    <Link
      to="/workspaces/$workspaceId"
      params={{ workspaceId: workspace.id }}
      title={workspace.name}
      className="block w-40 truncate text-foreground/80 hover:text-foreground hover:underline focus-visible:underline"
    >
      {workspace.name}
    </Link>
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
        <Link to="/projects/$projectId" params={{ projectId: p.id }} title={p.displayName} className="truncate font-medium hover:underline focus-visible:underline">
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
      <MiddleTruncate text={p.rootRelativePath} tail={12} className="w-32 font-mono text-[12px] text-muted-foreground" />
    ),
  };
  if (mode === 'archived' || mode === 'trashed') {
    const key = mode === 'archived' ? 'archivedAt' : 'trashedAt';
    return [
      name,
      path,
      { id: 'workspaces', header: t('views.columns.workspaces'), icon: FolderInputIcon, cell: (p) => <WorkspaceCell id={p.workspaceId} workspaces={workspaces} /> },
      { id: key, header: t(`views.columns.${key}`), icon: CalendarClockIcon, align: 'right', className: 'w-44', cell: (p) => <When iso={p[key]} /> },
      { id: 'lastOpened', header: t('views.columns.lastOpened'), icon: CalendarClockIcon, align: 'right', className: 'w-40', cell: (p) => <When iso={p.lastOpenedAt} /> },
    ];
  }
  return [
    name,
    { id: 'workspaces', header: t('views.columns.workspaces'), icon: FolderInputIcon, cell: (p) => <WorkspaceCell id={p.workspaceId} workspaces={workspaces} /> },
    path,
    { id: 'engine', header: t('views.columns.engine'), icon: CogIcon, className: 'w-28', cell: (p) => ENGINE_LABEL[p.settings.engine] ?? p.settings.engine },
    { id: 'rootTex', header: t('views.columns.rootTex'), icon: FileCode2Icon, className: 'w-36', cell: (p) => (p.settings.rootTex ? <MiddleTruncate text={p.settings.rootTex} tail={10} className="w-36 font-mono text-[12px]" /> : '—') },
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

/** Bulk "Move to workspace": one choice for every selected project, "No workspace" included. */
function MoveItems({ projects, onDone }: { projects: readonly Project[]; onDone: () => void }) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces().data ?? [];
  const move = useMoveProjects();
  if (!workspaces.length) return <DropdownMenuItem disabled>{t('shell.noWorkspaces')}</DropdownMenuItem>;
  const current = new Set(projects.map((p) => p.workspaceId ?? null));
  const only = current.size === 1 ? [...current][0] : undefined;
  const options: { id: string | null; label: string }[] = [{ id: null, label: t('views.tabs.unfiled') }, ...workspaces.map((w) => ({ id: w.id, label: w.name }))];
  return options.map((o) => (
    <DropdownMenuItem key={o.id ?? 'none'} disabled={move.isPending} onSelect={() => o.id !== only && move.mutate({ projectIds: projects.map((p) => p.id), workspaceId: o.id }, { onSuccess: onDone })}>
      <CheckIcon aria-hidden className={cn('size-3.5', o.id !== only && 'invisible')} />
      <span className="truncate">{o.label}</span>
    </DropdownMenuItem>
  ));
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

/** Actions for the selected rows, shown in the toolbar's selection bar. */
export function ProjectBulkActions({ mode, selected, workspaceId, onDone, onDelete }: { mode: ProjectViewMode; selected: Project[]; workspaceId?: string; onDone: () => void; onDelete: (p: Project[]) => void }) {
  const { t } = useTranslation();
  const lifecycle = useProjectLifecycle();
  const move = useMoveProjects();
  const ids = selected.map((p) => p.id);
  const run = (change: 'archive' | 'trash', value: boolean) => lifecycle.mutate({ projectIds: ids, change, value }, { onSuccess: onDone });
  const busy = lifecycle.isPending || move.isPending;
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
            {t('views.actions.moveToWorkspace')}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            <MoveItems projects={selected} onDone={onDone} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {mode === 'workspace' && workspaceId && (
        <button type="button" disabled={busy} onClick={() => move.mutate({ projectIds: ids, workspaceId: null }, { onSuccess: onDone })} className={toolbarButton}>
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
  empty,
  onDelete,
}: {
  mode: ProjectViewMode;
  rows: readonly Project[];
  loading: boolean;
  selection: ReadonlySet<string>;
  onSelectionChange: (next: Set<string>) => void;
  workspaceId?: string;
  empty: DataTableEmpty;
  onDelete: (p: Project[]) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const columns = useColumns(mode);
  const menu = useProjectMenu({ mode, workspaceId, onDelete });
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
      rowActions={(p) => <ActionsDropdown label={t('views.rowActions', { name: p.displayName })} entries={menu(p)} className={cn(toolbarButton, 'size-8 justify-center px-0')} />}
      rowMenu={menu}
      empty={empty}
      loading={loading}
    />
  );
}
