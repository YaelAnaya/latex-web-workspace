import { useNavigate } from '@tanstack/react-router';
import { ArchiveIcon, ArchiveRestoreIcon, CogIcon, FolderClosedIcon, FolderInputIcon, FolderMinusIcon, Trash2Icon, UndoIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { withSeparators, type MenuEntry } from '@/components/app/menu/menu-entries';
import { useWorkspaceMembership, useWorkspaces } from '@/features/workspaces/api';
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
  const membership = useWorkspaceMembership();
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
          type: 'sub',
          id: 'workspaces',
          label: t('views.actions.workspaces'),
          icon: FolderInputIcon,
          empty: t('shell.noWorkspaces'),
          entries: workspaces.map((w) => {
            const member = project.workspaceIds?.includes(w.id) ?? false;
            return { type: 'item' as const, id: w.id, label: w.name, checked: member, onSelect: () => membership.mutate({ workspaceId: w.id, projectIds: ids, member: !member }) };
          }),
        },
        ...(mode === 'workspace' && workspaceId
          ? [{ type: 'item' as const, id: 'remove', label: t('views.actions.removeFromWorkspace'), icon: FolderMinusIcon, onSelect: () => membership.mutate({ workspaceId, projectIds: ids, member: false }) }]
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
