import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { ChevronDownIcon, FolderInputIcon, FolderPlusIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/app/QueryState';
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
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useFilteredProjects } from '@/features/projects/api';
import { CreateProjectDialog } from '@/features/projects/components/CreateProjectDialog';
import { ConfirmUnregister, ProjectBulkActions, ProjectsTable } from '@/features/projects/components/ProjectViews';
import { ProjectTableFooter, ProjectTableToolbar } from '@/features/projects/components/ProjectTableChrome';
import { useEmptyCopy, useProjectTableState, type ProjectTab } from '@/features/projects/components/use-project-table';
import { QueryNoticeChip, QueryNoticeToast } from '@/features/shell/QueryNotice';
import { useQueryNotice } from '@/features/shell/use-query-notice';
import { toolbarButton, ViewHeader } from '@/features/shell/ViewHeader';
import { useDeleteWorkspace, useMoveProjects, useRenameWorkspace, useWorkspace, useWorkspaces } from '@/features/workspaces/api';
import type { Project, Workspace } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';

const TABS: readonly ProjectTab[] = ['all', 'recent'];

const route = getRouteApi('/app/shell/workspaces/$workspaceId');

function RenameDialog({ workspace, open, onOpenChange }: { workspace: Workspace; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const rename = useRenameWorkspace();
  const errorMessage = useErrorMessage();
  const [name, setName] = useState(workspace.name);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            rename.mutate({ workspaceId: workspace.id, name }, { onSuccess: () => onOpenChange(false) });
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('views.workspace.rename')}</DialogTitle>
          </DialogHeader>
          <Input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label={t('shell.workspaceName')} aria-invalid={rename.isError || undefined} />
          {rename.isError && <p className="text-[12.5px] text-error">{errorMessage(rename.error)}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!name.trim() || rename.isPending}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Pick active projects from elsewhere; a project in another workspace moves here (one per project). */
function AddProjectsDialog({ workspace, open, onOpenChange }: { workspace: Workspace; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const active = useFilteredProjects('active');
  const workspaces = useWorkspaces().data ?? [];
  const move = useMoveProjects();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const candidates = useMemo(
    () =>
      (active.data ?? [])
        .filter((p) => p.workspaceId !== workspace.id)
        .filter((p) => `${p.displayName} ${p.rootRelativePath}`.toLowerCase().includes(query.trim().toLowerCase())),
    [active.data, query, workspace.id],
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setPicked(new Set());
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('views.workspace.addProjects')}</DialogTitle>
          <DialogDescription>{t('views.workspace.addProjectsDescription', { name: workspace.name })}</DialogDescription>
        </DialogHeader>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('views.filterPlaceholder')} aria-label={t('views.filter')} />
        <ul className="max-h-72 overflow-y-auto border border-border">
          {candidates.map((p) => (
            <li key={p.id} className="border-b border-border last:border-b-0">
              <label className="flex h-10 cursor-default items-center gap-3 px-3 hover:bg-muted">
                <Checkbox
                  checked={picked.has(p.id)}
                  onCheckedChange={(v) => {
                    const next = new Set(picked);
                    if (v === true) next.add(p.id);
                    else next.delete(p.id);
                    setPicked(next);
                  }}
                />
                <span className="min-w-0 flex-1 truncate font-medium" title={p.displayName}>
                  {p.displayName}
                </span>
                {/* Where it lives now: picking it moves it here. */}
                <span className="max-w-40 shrink-0 truncate text-[12px] text-muted-foreground">
                  {p.workspaceId ? t('views.workspace.movesFrom', { name: workspaces.find((w) => w.id === p.workspaceId)?.name ?? '…' }) : t('views.tabs.unfiled')}
                </span>
              </label>
            </li>
          ))}
          {candidates.length === 0 && <li className="px-3 py-6 text-center text-muted-foreground">{t('views.workspace.nothingToAdd')}</li>}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={picked.size === 0 || move.isPending}
            onClick={() => move.mutate({ projectIds: [...picked], workspaceId: workspace.id }, { onSuccess: () => onOpenChange(false) })}
          >
            {t('views.workspace.addSelected', { count: picked.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WorkspaceMenu({ workspace }: { workspace: Workspace }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const remove = useDeleteWorkspace();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label={t('views.workspace.menu')} className={cn(toolbarButton, 'size-7 justify-center px-0')}>
          <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <PencilIcon aria-hidden />
            {t('views.workspace.rename')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2Icon aria-hidden />
            {t('views.workspace.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {renaming && <RenameDialog workspace={workspace} open={renaming} onOpenChange={setRenaming} />}
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('views.workspace.deleteTitle', { name: workspace.name })}</AlertDialogTitle>
            <AlertDialogDescription>{t('views.workspace.deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate(workspace.id, { onSuccess: () => void navigate({ to: '/projects' }) })}>
              {t('views.workspace.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** /workspaces/$workspaceId: the active projects of one workspace. */
export function WorkspaceViewPage() {
  const { t } = useTranslation();
  const { workspaceId } = route.useParams();
  const workspace = useWorkspace(workspaceId);
  const projects = useFilteredProjects('active', workspaceId);
  const table = useProjectTableState(projects.data, { key: 'lastOpened', dir: 'desc' }, TABS);
  const [toDelete, setToDelete] = useState<Project[] | null>(null);
  const [adding, setAdding] = useState(false);
  const selected = table.rows.filter((p) => table.selection.has(p.id));
  const ws = workspace.data;

  const notice = useQueryNotice(projects);
  const emptyCopy = useEmptyCopy(table.total, table.query, {
    illustration: 'workspace',
    title: t('views.workspace.empty'),
    description: t('views.workspace.emptyDescription'),
    actions: (
      <>
        <Button size="sm" onClick={() => setAdding(true)}>
          <FolderPlusIcon data-icon="inline-start" />
          {t('views.workspace.addExisting')}
        </Button>
        <CreateProjectDialog
          workspaceId={workspaceId}
          trigger={
            <Button size="sm" variant="outline">
              <PlusIcon data-icon="inline-start" />
              {t('views.workspace.createHere')}
            </Button>
          }
        />
      </>
    ),
  });

  if (workspace.isError) {
    return <ErrorState title={t('views.workspace.notFound')} error={workspace.error} onRetry={() => void workspace.refetch()} className="m-6" />;
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={FolderInputIcon}
        parents={[t('shell.nav.workspaces')]}
        title={ws?.name ?? '…'}
        titleAddon={
          <>
            {ws && <WorkspaceMenu workspace={ws} />}
            <QueryNoticeChip notice={notice} />
          </>
        }
        actions={
          ws && (
            <>
              <Button variant="outline" onClick={() => setAdding(true)}>
                <FolderPlusIcon data-icon="inline-start" />
                {t('views.workspace.addProjects')}
              </Button>
              <CreateProjectDialog workspaceId={workspaceId} />
            </>
          )
        }
        selecting={selected.length > 0}
        toolbar={
          <ProjectTableToolbar
            table={table}
            tabs={TABS}
            sortOptions={['lastOpened', 'name', 'path']}
            onRefresh={() => void projects.refetch()}
            refreshing={projects.isFetching}
            bulkActions={<ProjectBulkActions mode="workspace" workspaceId={workspaceId} selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />}
          />
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        <ProjectsTable
          mode="workspace"
          workspaceId={workspaceId}
          rows={table.pageRows}
          loading={(projects.isPending && !projects.isError) || workspace.isPending}
          selection={table.selection}
          onSelectionChange={table.setSelection}
          onDelete={setToDelete}
          empty={notice.failing && !notice.hasData ? { title: t('states.loadFailedTitle'), ghost: false } : emptyCopy}
        />
      </main>
      <QueryNoticeToast notice={notice} className="right-4 bottom-14" />
      <ProjectTableFooter table={table} />
      {ws && <AddProjectsDialog workspace={ws} open={adding} onOpenChange={setAdding} />}
      <ConfirmUnregister projects={toDelete} onClose={() => setToDelete(null)} />
    </div>
  );
}
