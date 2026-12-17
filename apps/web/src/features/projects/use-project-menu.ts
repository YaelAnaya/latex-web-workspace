import { useNavigate } from '@tanstack/react-router';
import { ArchiveIcon, ArchiveRestoreIcon, CogIcon, FolderClosedIcon, FolderInputIcon, FolderMinusIcon, Trash2Icon, UndoIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { withSeparators, type MenuEntry } from '@/components/app/menu/menu-entries';
import { useMoveProjects, useWorkspaces } from '@/features/workspaces/api';
import type { Project } from '@/lib/api-contract';
import { useProjectLifecycle } from './api';
import type { ProjectViewMode } from './components/use-project-table';

/**
 * Actions of one project row, shared by its ••• menu and its right-click menu (and the sidebar's
 * recent projects), so every place offers the same thing.
 */
export function useProjectMenu({ mode, workspaceId, onDelete }: { mode: ProjectViewMode; workspaceId?: string; onDelete?: (p: Project[]) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const lifecycle = useProjectLifecycle();
  const move = useMoveProjects();
  const workspaces = useWorkspaces().data ?? [];
  return (project: Project): MenuEntry[] => {
    const ids = [project.id];
    if (mode === 'trashed') {
      return withSeparators([
        [{ type: 'item', id: 'restore', label: t('views.actions.restore'), icon: UndoIcon, onSelect: () => lifecycle.mutate({ projectIds: ids, change: 'trash', value: false }) }],
        onDelete ? [{ type: 'item', id: 'delete', label: t('views.actions.deletePermanently'), icon: Trash2Icon, destructive: true, onSelect: () => onDelete([project]) }] : [],
      ]);
    }
    return withSeparators([
      [
        { type: 'item', id: 'open', label: t('views.actions.open'), icon: FolderClosedIcon, onSelect: () => void navigate({ to: '/projects/$projectId', params: { projectId: project.id } }) },
        { type: 'item', id: 'settings', label: t('views.actions.settings'), icon: CogIcon, onSelect: () => void navigate({ to: '/projects/$projectId/settings', params: { projectId: project.id } }) },
      ],
      [
        {
          // One workspace per project (ADR-0007): a single choice, "No workspace" included.
          type: 'sub',
          id: 'workspace',
          label: t('views.actions.moveToWorkspace'),
          icon: FolderInputIcon,
          empty: t('shell.noWorkspaces'),
          entries: workspaces.length
            ? [
                { type: 'item' as const, id: 'none', label: t('views.tabs.unfiled'), checked: !project.workspaceId, onSelect: () => project.workspaceId && move.mutate({ projectIds: ids, workspaceId: null }) },
                ...workspaces.map((w) => ({
                  type: 'item' as const,
                  id: w.id,
                  label: w.name,
                  checked: project.workspaceId === w.id,
                  onSelect: () => project.workspaceId !== w.id && move.mutate({ projectIds: ids, workspaceId: w.id }),
                })),
              ]
            : [],
        },
        ...(mode === 'workspace' && workspaceId
          ? [{ type: 'item' as const, id: 'remove', label: t('views.actions.removeFromWorkspace'), icon: FolderMinusIcon, onSelect: () => move.mutate({ projectIds: ids, workspaceId: null }) }]
          : []),
      ],
      [
        mode === 'archived'
          ? { type: 'item', id: 'unarchive', label: t('views.actions.unarchive'), icon: ArchiveRestoreIcon, onSelect: () => lifecycle.mutate({ projectIds: ids, change: 'archive', value: false }) }
          : { type: 'item', id: 'archive', label: t('views.actions.archive'), icon: ArchiveIcon, onSelect: () => lifecycle.mutate({ projectIds: ids, change: 'archive', value: true }) },
        { type: 'item', id: 'trash', label: t('views.actions.trash'), icon: Trash2Icon, destructive: true, onSelect: () => lifecycle.mutate({ projectIds: ids, change: 'trash', value: true }) },
      ],
    ]);
  };
}
