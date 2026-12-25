import { isApiError } from '@latexws/api-client';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  FileImageIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MoreHorizontalIcon,
  RotateCwIcon,
  UploadIcon,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { EmptyState } from '@/components/app/states/EmptyState';
import { InlineError } from '@/components/app/states/InlineError';
import { PanelSkeleton } from '@/components/app/states/Skeletons';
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useEditorTabs } from '@/features/editor/editor-context';
import type { FileEntry } from '@/lib/api-contract';
import { isValidRelativePath, parentPath } from '@/lib/paths';
import { queryKeys } from '@/lib/query-keys';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { useSelectionStore } from '@/stores/selection-store';
import { assetUrl, fetchManifest, useCreateEntry, useCreateTextFile, useDeleteEntry, useFileList, useRenameEntry } from '../api';

export interface ExplorerProps {
  projectId: string;
  /** Opens a UTF-8 text file in a tab. */
  onOpenFile: (path: string) => void;
  /** Status-bar notices (errors, confirmations). */
  notify?: (message: string) => void;
  /** Close tabs (clean or confirmed) before a delete. */
  onCloseTabs?: (paths: string[]) => void;
  /** Saves the given dirty buffers; resolves the paths that could NOT be saved (conflict, error, …). */
  onSaveBuffers?: (paths: string[]) => Promise<string[]>;
  /** Read-only workspace (lease held elsewhere): no mutations. */
  readOnly?: boolean;
  /** Editor lease generation (every tree mutation is a lease-guarded write). */
  getLeaseGeneration?: () => string | null;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)$/i;
const isDir = (entry: Pick<FileEntry, 'kind'>) => entry.kind === 'dir';
const isText = (entry: FileEntry) => entry.kind === 'file' && entry.textual !== false;
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const within = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

type DialogState =
  | { kind: 'newFile' | 'newFolder'; dir: string }
  | { kind: 'rename'; entry: FileEntry }
  | { kind: 'delete'; entry: FileEntry }
  | { kind: 'preview'; entry: FileEntry }
  | null;

/**
 * Lazy file tree (WAI-ARIA tree): ↑/↓ move, →/← expand/collapse (or go to
 * child/parent), Home/End, Enter opens/toggles, F2 renames, Delete deletes
 * (confirmation lists affected open buffers; dirty ones block the delete). A
 * rename with dirty affected buffers offers "Save and rename" (saves them
 * first; any failure aborts the rename). Clean tabs follow the rename.
 * Text files open in tabs; images preview; other assets download.
 */
export function Explorer({ projectId, onOpenFile, notify, onCloseTabs, onSaveBuffers, readOnly = false, getLeaseGeneration }: ExplorerProps) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const root = useFileList(projectId, '');
  const activePath = useSelectionStore((s) => s.activePath);
  const { tabs } = useEditorTabs();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [savingBuffers, setSavingBuffers] = useState(false);
  const treeRef = useRef<HTMLUListElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const uploadDir = useRef('');

  const dirty = new Set(tabs.filter((tab) => tab.dirty).map((tab) => tab.path));
  const open = new Set(tabs.map((tab) => tab.path));

  const report = (error: unknown) => notify?.(isApiError(error) && error.status === 412 ? t('docs.explorer.changedMeanwhile') : errorMessage(error));

  const toggle = (path: string, force?: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      const shouldOpen = force ?? !next.has(path);
      if (shouldOpen) next.add(path);
      else next.delete(path);
      return next;
    });

  /** Expands every ancestor directory so `path` is visible in the tree. */
  const expandTo = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let dir = parentPath(path); dir; dir = parentPath(dir)) next.add(dir);
      return next;
    });

  const activate = (entry: FileEntry) => {
    if (isDir(entry)) toggle(entry.path);
    else if (isText(entry)) onOpenFile(entry.path);
    else if (IMAGE_EXT.test(entry.name)) setDialog({ kind: 'preview', entry });
    else download(entry);
  };

  const download = (entry: FileEntry) => {
    const a = document.createElement('a');
    a.href = assetUrl(projectId, entry.path);
    a.download = entry.name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  /** Directory new entries go into: the focused dir, else the focused file's parent. */
  const targetDir = (): string => {
    if (!focused) return '';
    const row = treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(focused)}"]`);
    return row?.dataset.kind === 'dir' ? focused : parentPath(focused);
  };

  /* ----- keyboard model ----- */
  const rows = () => Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[data-tree-row]') ?? []);
  const focusRow = (path: string | undefined) => {
    if (!path) return;
    setFocused(path);
    treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };

  const onRowKeyDown = (event: React.KeyboardEvent<HTMLElement>, entry: FileEntry) => {
    const list = rows();
    const index = list.findIndex((el) => el.dataset.path === entry.path);
    const at = (i: number) => list[Math.max(0, Math.min(list.length - 1, i))]?.dataset.path;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRow(at(index + 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRow(at(index - 1));
        break;
      case 'Home':
        event.preventDefault();
        focusRow(at(0));
        break;
      case 'End':
        event.preventDefault();
        focusRow(at(list.length - 1));
        break;
      case 'ArrowRight':
        event.preventDefault();
        if (isDir(entry)) {
          if (!expanded.has(entry.path)) toggle(entry.path, true);
          else if (list[index + 1] && parentPath(list[index + 1]!.dataset.path ?? '') === entry.path) focusRow(at(index + 1));
        }
        break;
      case 'ArrowLeft':
        event.preventDefault();
        if (isDir(entry) && expanded.has(entry.path)) toggle(entry.path, false);
        else if (parentPath(entry.path)) focusRow(parentPath(entry.path));
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        activate(entry);
        break;
      case 'F2':
        event.preventDefault();
        if (!readOnly) setDialog({ kind: 'rename', entry });
        break;
      case 'Delete':
      case 'Backspace':
        if (event.key === 'Backspace' && !event.metaKey) break;
        event.preventDefault();
        if (!readOnly) setDialog({ kind: 'delete', entry });
        break;
    }
  };

  /* ----- mutations ----- */
  const createText = useCreateTextFile(projectId);
  // Tree mutations are lease-guarded writes: they carry this tab's lease generation.
  const leaseGeneration = () => getLeaseGeneration?.() ?? null;
  const createEntry = useCreateEntry(projectId, leaseGeneration);
  const rename = useRenameEntry(projectId, leaseGeneration);
  const remove = useDeleteEntry(projectId, leaseGeneration);

  const onUpload = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const path = join(uploadDir.current, file.name);
    try {
      await createEntry.mutateAsync({ path, kind: 'asset', file });
      expandTo(path);
      notify?.(t('docs.explorer.uploaded', { name: file.name }));
    } catch (error) {
      report(error);
    } finally {
      if (uploadRef.current) uploadRef.current.value = '';
    }
  };

  const closeDialog = () => {
    setDialog(null);
    setRenameError(null);
  };

  const tree = root.data;
  const loading = root.isPending;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t('workspace.explorer.title')}>
        <IconButton label={t('workspace.explorer.newFile')} size="icon-xs" disabled={readOnly} onClick={() => setDialog({ kind: 'newFile', dir: targetDir() })}>
          <FilePlusIcon />
        </IconButton>
        <IconButton label={t('docs.explorer.newFolder')} size="icon-xs" disabled={readOnly} onClick={() => setDialog({ kind: 'newFolder', dir: targetDir() })}>
          <FolderPlusIcon />
        </IconButton>
        <IconButton
          label={t('docs.explorer.upload')}
          size="icon-xs"
          disabled={readOnly || createEntry.isPending}
          onClick={() => {
            uploadDir.current = targetDir();
            uploadRef.current?.click();
          }}
        >
          <UploadIcon />
        </IconButton>
        <IconButton
          label={t('docs.explorer.refresh')}
          size="icon-xs"
          onClick={() => void queryClient.invalidateQueries({ queryKey: ['projects', projectId, 'files'] })}
        >
          <RotateCwIcon />
        </IconButton>
        <input ref={uploadRef} type="file" className="hidden" tabIndex={-1} aria-hidden onChange={(e) => void onUpload(e.target.files)} />
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        {root.isError ? (
          <InlineError title={t('workspace.explorer.loadFailedTitle')} error={root.error} onRetry={() => void root.refetch()} retrying={root.isFetching} />
        ) : loading ? (
          <PanelSkeleton variant="tree" label={t('common.loading')} />
        ) : !tree || tree.length === 0 ? (
          <EmptyState
            size="panel"
            illustration="files"
            title={t('workspace.explorer.empty')}
            description={t('docs.explorer.emptyDescription')}
            actions={
              <Button size="sm" disabled={readOnly} onClick={() => setDialog({ kind: 'newFile', dir: targetDir() })}>
                <FilePlusIcon data-icon="inline-start" strokeWidth={1.5} />
                {t('workspace.explorer.newFile')}
              </Button>
            }
          />
        ) : (
          <ul ref={treeRef} role="tree" aria-label={t('workspace.explorer.title')} className="p-1.5">
            <EntryList
              entries={tree}
              level={1}
              ctx={{
                projectId,
                expanded,
                focused: focused ?? tree[0]?.path ?? null,
                activePath,
                dirty,
                open,
                readOnly,
                onFocus: setFocused,
                onActivate: activate,
                onKeyDown: onRowKeyDown,
                onAction: (action, entry) => {
                  if (action === 'download') download(entry);
                  else if (action === 'newFile' || action === 'newFolder') setDialog({ kind: action, dir: isDir(entry) ? entry.path : parentPath(entry.path) });
                  else setDialog({ kind: action, entry });
                },
              }}
            />
          </ul>
        )}
      </div>

      <NameDialog
        state={dialog && (dialog.kind === 'newFile' || dialog.kind === 'newFolder' || dialog.kind === 'rename') ? dialog : null}
        pending={createText.isPending || createEntry.isPending || rename.isPending || savingBuffers}
        dirtyPaths={[...dirty]}
        canSave={onSaveBuffers !== undefined}
        error={renameError}
        onClose={closeDialog}
        onSubmit={async (state, path) => {
          try {
            setRenameError(null);
            if (state.kind === 'rename') {
              // FR-01: affected dirty buffers are resolved (saved) before the rename; any failure aborts it.
              const dirtyAffected = [...dirty].filter((p) => within(p, state.entry.path));
              if (dirtyAffected.length > 0) {
                if (!onSaveBuffers) return;
                setSavingBuffers(true);
                let failed: string[];
                try {
                  failed = await onSaveBuffers(dirtyAffected);
                } finally {
                  setSavingBuffers(false);
                }
                if (failed.length > 0) {
                  const message = t('docs.explorer.renameSaveFailed', { paths: failed.join(', ') });
                  setRenameError(message);
                  notify?.(message);
                  return;
                }
              }
            }
            if (state.kind === 'newFile') {
              await createText.mutateAsync({ path, generation: leaseGeneration() });
              expandTo(path);
              onOpenFile(path);
            } else if (state.kind === 'newFolder') {
              await createEntry.mutateAsync({ path, kind: 'directory' });
              expandTo(path);
            } else if (state.kind === 'rename') {
              await rename.mutateAsync({ from: state.entry.path, to: path });
              // Tabs follow through the file.renamed event; keep the tree expanded at the new place.
              expandTo(path);
              if (expanded.has(state.entry.path)) toggle(path, true);
              void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId).files(parentPath(path)) });
            }
            setFocused(path);
            closeDialog();
          } catch (error) {
            report(error);
          }
        }}
      />

      <DeleteDialog
        entry={dialog?.kind === 'delete' ? dialog.entry : null}
        openPaths={[...open]}
        dirtyPaths={[...dirty]}
        pending={remove.isPending}
        onClose={() => setDialog(null)}
        onConfirm={async (entry) => {
          try {
            const manifest = await fetchManifest(projectId, entry.path);
            const affected = [...open].filter((p) => within(p, entry.path));
            await remove.mutateAsync({ path: entry.path, expectedHash: manifest.hash });
            onCloseTabs?.(affected);
            setDialog(null);
            notify?.(t('docs.explorer.deleted', { name: entry.name }));
          } catch (error) {
            report(error);
          }
        }}
      />

      <Dialog open={dialog?.kind === 'preview'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{dialog?.kind === 'preview' ? dialog.entry.path : ''}</DialogTitle>
            <DialogDescription>{t('docs.explorer.previewDescription')}</DialogDescription>
          </DialogHeader>
          {dialog?.kind === 'preview' && (
            <div className="grid max-h-[70vh] place-items-center overflow-auto rounded-md border border-border bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-2">
              <img src={assetUrl(projectId, dialog.entry.path)} alt={dialog.entry.name} className="max-h-[65vh] max-w-full object-contain" />
            </div>
          )}
          <DialogFooter>
            {dialog?.kind === 'preview' && (
              <Button variant="outline" onClick={() => download(dialog.entry)}>
                {t('docs.explorer.download')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type RowAction = 'rename' | 'delete' | 'download' | 'newFile' | 'newFolder';

interface TreeContext {
  projectId: string;
  expanded: ReadonlySet<string>;
  focused: string | null;
  activePath: string | null;
  dirty: ReadonlySet<string>;
  open: ReadonlySet<string>;
  readOnly: boolean;
  onFocus: (path: string) => void;
  onActivate: (entry: FileEntry) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>, entry: FileEntry) => void;
  onAction: (action: RowAction, entry: FileEntry) => void;
}

function EntryList({ entries, level, ctx }: { entries: readonly FileEntry[]; level: number; ctx: TreeContext }) {
  return (
    <>
      {entries.map((entry, index) => (
        <EntryRow key={entry.path} entry={entry} level={level} posinset={index + 1} setsize={entries.length} ctx={ctx} />
      ))}
    </>
  );
}

function EntryRow({ entry, level, posinset, setsize, ctx }: { entry: FileEntry; level: number; posinset: number; setsize: number; ctx: TreeContext }) {
  const { t } = useTranslation();
  const dir = isDir(entry);
  const expanded = dir && ctx.expanded.has(entry.path);
  const dirtyInside = dir ? [...ctx.dirty].some((p) => within(p, entry.path)) : ctx.dirty.has(entry.path);
  const Icon = dir ? (expanded ? FolderOpenIcon : FolderIcon) : isText(entry) ? FileTextIcon : IMAGE_EXT.test(entry.name) ? FileImageIcon : FileIcon;
  return (
    <li role="none">
      <div
        role="treeitem"
        data-tree-row
        data-path={entry.path}
        data-kind={entry.kind}
        aria-level={level}
        aria-posinset={posinset}
        aria-setsize={setsize}
        aria-expanded={dir ? expanded : undefined}
        aria-selected={entry.path === ctx.activePath}
        tabIndex={ctx.focused === entry.path ? 0 : -1}
        onFocus={() => ctx.onFocus(entry.path)}
        onClick={() => {
          ctx.onFocus(entry.path);
          ctx.onActivate(entry);
        }}
        onKeyDown={(e) => ctx.onKeyDown(e, entry)}
        className={cn(
          'group flex h-7 cursor-pointer items-center gap-1 pr-1 text-[13px] outline-none select-none hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
          entry.path === ctx.activePath && 'bg-muted font-medium',
        )}
        style={{ paddingLeft: 4 + 16 * (level - 1) }}
        title={entry.path}
      >
        <span className="grid size-4 shrink-0 place-items-center text-muted-foreground" aria-hidden>
          {dir && (expanded ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />)}
        </span>
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className={cn('min-w-0 flex-1 truncate', !dir && !isText(entry) && 'text-muted-foreground')}>{entry.name}</span>
        {dirtyInside && (
          <>
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-foreground/70" />
            <span className="sr-only">({t('workspace.editor.dirty')})</span>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              tabIndex={-1}
              aria-label={t('docs.explorer.actions', { name: entry.name })}
              onClick={(e) => e.stopPropagation()}
              className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 aria-expanded:opacity-100"
            >
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            {dir && (
              <>
                <DropdownMenuItem disabled={ctx.readOnly} onSelect={() => ctx.onAction('newFile', entry)}>
                  {t('workspace.explorer.newFile')}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={ctx.readOnly} onSelect={() => ctx.onAction('newFolder', entry)}>
                  {t('docs.explorer.newFolder')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {!dir && (
              <DropdownMenuItem onSelect={() => ctx.onAction('download', entry)}>{t('docs.explorer.download')}</DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={ctx.readOnly} onSelect={() => ctx.onAction('rename', entry)}>
              {t('docs.explorer.rename')} <span className="ml-auto text-[11px] text-muted-foreground">F2</span>
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={ctx.readOnly} onSelect={() => ctx.onAction('delete', entry)}>
              {t('docs.explorer.delete')} <span className="ml-auto text-[11px] text-muted-foreground">{t('docs.explorer.deleteKey')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded && <DirectoryChildren path={entry.path} level={level + 1} ctx={ctx} />}
    </li>
  );
}

function DirectoryChildren({ path, level, ctx }: { path: string; level: number; ctx: TreeContext }) {
  const { t } = useTranslation();
  const children = useFileList(ctx.projectId, path);
  if (children.isPending)
    return (
      <ul role="group">
        <li role="none" className="flex h-7 items-center gap-2 text-[12px] text-muted-foreground" style={{ paddingLeft: 4 + 16 * level }}>
          <Spinner className="size-3" /> {t('common.loading')}
        </li>
      </ul>
    );
  if (children.isError)
    return (
      <ul role="group">
        <li role="none" className="flex h-7 items-center gap-2 text-[12px] text-destructive" style={{ paddingLeft: 4 + 16 * level }}>
          {t('docs.explorer.loadFailed')}
          <Button size="xs" variant="ghost" onClick={() => void children.refetch()}>
            {t('common.retry')}
          </Button>
        </li>
      </ul>
    );
  if (children.data.length === 0)
    return (
      <ul role="group">
        <li role="none" className="flex h-7 items-center text-[12px] text-muted-foreground italic" style={{ paddingLeft: 4 + 16 * level + 20 }}>
          {t('docs.explorer.emptyFolder')}
        </li>
      </ul>
    );
  return (
    <ul role="group">
      <EntryList entries={children.data} level={level} ctx={ctx} />
    </ul>
  );
}

function NameDialog({
  state,
  pending,
  dirtyPaths,
  canSave,
  error,
  onClose,
  onSubmit,
}: {
  state: Extract<DialogState, { kind: 'newFile' | 'newFolder' | 'rename' }> | null;
  pending: boolean;
  /** Every dirty open tab (the form narrows it to those a rename affects). */
  dirtyPaths: readonly string[];
  canSave: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (state: Extract<DialogState, { kind: 'newFile' | 'newFolder' | 'rename' }>, path: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const initial = state?.kind === 'rename' ? state.entry.path : state ? join(state.dir, state.kind === 'newFile' ? t('docs.explorer.defaultFileName') : '') : '';
  return (
    <Dialog open={state !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {state && (
          <NameForm
            key={`${state.kind}:${initial}`}
            state={state}
            initial={initial}
            pending={pending}
            dirtyPaths={dirtyPaths}
            canSave={canSave}
            error={error}
            onCancel={onClose}
            onSubmit={onSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function NameForm({
  state,
  initial,
  pending,
  dirtyPaths,
  canSave,
  error,
  onCancel,
  onSubmit,
}: {
  state: Extract<DialogState, { kind: 'newFile' | 'newFolder' | 'rename' }>;
  initial: string;
  pending: boolean;
  dirtyPaths: readonly string[];
  canSave: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (state: Extract<DialogState, { kind: 'newFile' | 'newFolder' | 'rename' }>, path: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const path = value.trim();
  const dirtyAffected = state.kind === 'rename' ? dirtyPaths.filter((p) => within(p, state.entry.path)) : [];
  const valid = isValidRelativePath(path) && (state.kind !== 'rename' || path !== state.entry.path) && (dirtyAffected.length === 0 || canSave);
  const title =
    state.kind === 'rename' ? t('docs.explorer.renameTitle', { name: state.entry.name }) : state.kind === 'newFile' ? t('workspace.explorer.newFile') : t('docs.explorer.newFolder');
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !pending) void onSubmit(state, path);
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{state.kind === 'rename' ? t('docs.explorer.renameDescription') : t('docs.explorer.pathDescription')}</DialogDescription>
      </DialogHeader>
      <Input
        autoFocus
        value={value}
        aria-label={t('docs.explorer.pathLabel')}
        aria-invalid={path.length > 0 && !valid}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => {
          // Select the base name (without extension) for quick edits.
          const start = value.lastIndexOf('/') + 1;
          const dot = value.lastIndexOf('.');
          e.currentTarget.setSelectionRange(start, dot > start ? dot : value.length);
        }}
        className="font-mono"
      />
      {path.length > 0 && !isValidRelativePath(path) && <p className="text-[12px] text-destructive">{t('docs.explorer.invalidPath')}</p>}
      {dirtyAffected.length > 0 && (
        <div className="text-[13px]">
          <p className="mb-1 font-medium">{t('docs.explorer.dirtyAffectedBuffers', { count: dirtyAffected.length })}</p>
          <ul aria-label={t('docs.explorer.dirtyAffectedBuffers', { count: dirtyAffected.length })} className="max-h-40 overflow-auto rounded-md border border-border font-mono text-[12px]">
            {dirtyAffected.map((p) => (
              <li key={p} className="flex items-center gap-2 px-2 py-1">
                <span className="truncate">{p}</span>
                <span className="ml-auto shrink-0 font-sans text-warning">{t('workspace.editor.dirty')}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-warning">{t('docs.explorer.renameSaveFirst')}</p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-[12px] text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={!valid || pending}>
          {state.kind === 'rename' ? (dirtyAffected.length > 0 ? t('docs.explorer.saveAndRename') : t('docs.explorer.rename')) : t('docs.explorer.create')}
        </Button>
      </DialogFooter>
    </form>
  );
}

function DeleteDialog({
  entry,
  openPaths,
  dirtyPaths,
  pending,
  onClose,
  onConfirm,
}: {
  entry: FileEntry | null;
  openPaths: readonly string[];
  dirtyPaths: readonly string[];
  pending: boolean;
  onClose: () => void;
  onConfirm: (entry: FileEntry) => Promise<void>;
}) {
  const { t } = useTranslation();
  const affected = entry ? openPaths.filter((p) => within(p, entry.path)) : [];
  const dirtyAffected = entry ? dirtyPaths.filter((p) => within(p, entry.path)) : [];
  return (
    <AlertDialog open={entry !== null} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{entry ? t(isDir(entry) ? 'docs.explorer.deleteFolderTitle' : 'docs.explorer.deleteTitle', { name: entry.name }) : ''}</AlertDialogTitle>
          <AlertDialogDescription>{entry ? t('docs.explorer.deleteDescription', { path: entry.path }) : ''}</AlertDialogDescription>
        </AlertDialogHeader>
        {affected.length > 0 && (
          <div className="text-[13px]">
            <p className="mb-1 font-medium">{t('docs.explorer.affectedBuffers', { count: affected.length })}</p>
            <ul className="max-h-40 overflow-auto rounded-md border border-border font-mono text-[12px]">
              {affected.map((p) => (
                <li key={p} className="flex items-center gap-2 px-2 py-1">
                  <span className="truncate">{p}</span>
                  {dirtyAffected.includes(p) && <span className="ml-auto shrink-0 font-sans text-warning">{t('workspace.editor.dirty')}</span>}
                </li>
              ))}
            </ul>
            {dirtyAffected.length > 0 && <p className="mt-2 text-warning">{t('docs.explorer.dirtyBlocks')}</p>}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || dirtyAffected.length > 0}
            onClick={(e) => {
              e.preventDefault();
              if (entry) void onConfirm(entry);
            }}
          >
            {t('docs.explorer.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PanelHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    // Section header (Línea): 40px with a bottom border, aligned with the editor and PDF headers.
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-3">
      <h2 className="mr-auto text-[12px] font-medium text-foreground">{title}</h2>
      {children}
    </div>
  );
}
