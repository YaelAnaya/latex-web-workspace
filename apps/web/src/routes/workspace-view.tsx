import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { ChevronDownIcon, FolderInputIcon, FolderPlusIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTableFooterButton } from '@/components/app/DataTable';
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
import { useProjectTableState } from '@/features/projects/components/use-project-table';
import { FilterInput, SelectionBar, SortMenu, toolbarButton, ViewHeader } from '@/features/shell/ViewHeader';
import { useDeleteWorkspace, useRenameWorkspace, useWorkspace, useWorkspaceMembership } from '@/features/workspaces/api';
import type { Project, Workspace } from '@/lib/api-contract';
import { api } from '@/lib/api';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { EmptyRows } from './projects';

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

/** Pick active projects that are not yet members. */
function AddProjectsDialog({ workspace, open, onOpenChange }: { workspace: Workspace; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const active = useFilteredProjects('active');
  const membership = useWorkspaceMembership();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const candidates = useMemo(
    () =>
      (active.data ?? [])
        .filter((p) => !p.workspaceIds?.includes(workspace.id))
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
                <span className="min-w-0 flex-1 truncate font-medium">{p.displayName}</span>
                <span className="truncate font-mono text-[12px] text-muted-foreground">{p.rootRelativePath}</span>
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
            disabled={picked.size === 0 || membership.isPending}
            onClick={() => membership.mutate({ workspaceId: workspace.id, projectIds: [...picked], member: true }, { onSuccess: () => onOpenChange(false) })}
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
  const table = useProjectTableState(projects.data, { key: 'lastOpened', dir: 'desc' });
  const [toDelete, setToDelete] = useState<Project[] | null>(null);
  const [adding, setAdding] = useState(false);
  const selected = table.rows.filter((p) => table.selection.has(p.id));
  const ws = workspace.data;
  // A project created here joins this workspace before the editor opens.
  const joinOnCreate = (p: Project) =>
    api.typed.PUT('/api/v1/workspaces/{workspaceId}/projects/{projectId}', { params: { path: { workspaceId, projectId: p.id } } });

  if (workspace.isError) {
    return <ErrorState title={t('views.workspace.notFound')} error={workspace.error} onRetry={() => void workspace.refetch()} className="m-6" />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={FolderInputIcon}
        parents={[t('shell.nav.workspaces')]}
        title={ws?.name ?? '…'}
        titleAddon={ws && <WorkspaceMenu workspace={ws} />}
        actions={
          ws && (
            <>
              <Button variant="outline" onClick={() => setAdding(true)}>
                <FolderPlusIcon data-icon="inline-start" />
                {t('views.workspace.addProjects')}
              </Button>
              <CreateProjectDialog onCreated={joinOnCreate} />
            </>
          )
        }
        toolbar={
          selected.length > 0 ? (
            <SelectionBar count={selected.length} onClear={() => table.setSelection(new Set())}>
              <ProjectBulkActions mode="workspace" workspaceId={workspaceId} selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />
            </SelectionBar>
          ) : (
            <>
              <FilterInput value={table.query} onChange={table.setQuery} />
              <SortMenu
                value={table.sort}
                onChange={table.setSort}
                options={[
                  { key: 'lastOpened', label: t('views.sortBy.lastOpened') },
                  { key: 'name', label: t('views.sortBy.name') },
                  { key: 'path', label: t('views.sortBy.path') },
                ]}
              />
              <span className="ml-auto px-2.5 text-[12px] text-muted-foreground tabular-nums">{t('views.count', { count: table.rows.length })}</span>
            </>
          )
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        <ProjectsTable
          mode="workspace"
          workspaceId={workspaceId}
          rows={table.rows}
          loading={projects.isPending || workspace.isPending}
          selection={table.selection}
          onSelectionChange={table.setSelection}
          onDelete={setToDelete}
          empty={
            table.query ? (
              <EmptyRows title={t('views.projects.noMatch', { query: table.query })} />
            ) : (
              <EmptyRows title={t('views.workspace.empty')} description={t('views.workspace.emptyDescription')} />
            )
          }
          footer={
            <div className="flex">
              <DataTableFooterButton icon={FolderPlusIcon} onClick={() => setAdding(true)} className="w-auto pr-4">
                {t('views.workspace.addProjects')}
              </DataTableFooterButton>
              <CreateProjectDialog
                onCreated={joinOnCreate}
                trigger={
                  <DataTableFooterButton icon={PlusIcon} className="w-auto pl-4">
                    {t('projects.newProject')}
                  </DataTableFooterButton>
                }
              />
            </div>
          }
        />
      </main>
      {ws && <AddProjectsDialog workspace={ws} open={adding} onOpenChange={setAdding} />}
      <ConfirmUnregister projects={toDelete} onClose={() => setToDelete(null)} />
    </div>
  );
}
