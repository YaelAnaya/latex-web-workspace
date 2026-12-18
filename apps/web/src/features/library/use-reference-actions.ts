import { ClipboardCopyIcon, DownloadIcon, FolderInputIcon, PanelRightOpenIcon, Trash2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { withSeparators, type MenuEntry } from '@/components/app/menu/menu-entries';
import { toast } from '@/components/app/toast/toast-store';
import { useFilteredProjects } from '@/features/projects/api';
import type { Project, Reference } from '@/lib/api-contract';
import { downloadLibraryExport, useSetUsage } from './api';
import { useLibraryErrorMessage } from './use-library-error';

/** "Use in project": one batch request for the given references, with a toast either way. */
export function useUseInProject() {
  const { t } = useTranslation();
  const setUsage = useSetUsage();
  const errorMessage = useLibraryErrorMessage();
  const run = (refs: readonly Pick<Reference, 'id'>[], project: Pick<Project, 'id' | 'displayName'>, onDone?: () => void) =>
    setUsage.mutate(
      { referenceIds: refs.map((r) => r.id), projectId: project.id, used: true },
      {
        onSuccess: () => {
          toast({ tone: 'success', title: t('views.library.toasts.used', { count: refs.length, project: project.displayName }), description: t('views.library.toasts.usedDescription'), scope: project.displayName });
          onDone?.();
        },
        onError: (error) => toast({ tone: 'error', title: t('views.library.toasts.useFailed'), description: errorMessage(error) }),
      },
    );
  return { run, pending: setUsage.isPending };
}

/** Exports the given references (or the whole library) as a `.bib` download. */
export function useExportReferences() {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  return (refs?: readonly Reference[]) => {
    const filename = refs?.length === 1 ? `${refs[0]!.citekey}.bib` : 'library.bib';
    downloadLibraryExport(
      refs?.map((r) => r.id),
      filename,
    ).catch((error: unknown) => toast({ tone: 'error', title: t('views.library.toasts.exportFailed'), description: errorMessage(error) }));
  };
}

/** Actions of one reference row, shared by its ••• menu and its right-click menu. */
export function useReferenceMenu({ onInspect, onDelete }: { onInspect: (r: Reference) => void; onDelete: (refs: Reference[]) => void }) {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active').data ?? [];
  const use = useUseInProject();
  const exportRefs = useExportReferences();
  return (ref: Reference): MenuEntry[] =>
    withSeparators([
      [{ type: 'item', id: 'details', label: t('views.library.actions.details'), icon: PanelRightOpenIcon, onSelect: () => onInspect(ref) }],
      [
        {
          type: 'sub',
          id: 'use',
          label: t('views.library.actions.useInProject'),
          icon: FolderInputIcon,
          empty: t('views.library.actions.noProjects'),
          entries: projects.map((p) => ({ type: 'item' as const, id: p.id, label: p.displayName, onSelect: () => use.run([ref], p) })),
        },
        {
          type: 'item',
          id: 'copy',
          label: t('views.library.actions.copyKey'),
          icon: ClipboardCopyIcon,
          onSelect: () => void navigator.clipboard?.writeText(ref.citekey).then(() => toast({ tone: 'info', title: t('views.library.toasts.keyCopied', { key: ref.citekey }) })),
        },
        { type: 'item', id: 'export', label: t('views.library.actions.export'), icon: DownloadIcon, onSelect: () => exportRefs([ref]) },
      ],
      [{ type: 'item', id: 'delete', label: t('views.library.actions.delete'), icon: Trash2Icon, destructive: true, onSelect: () => onDelete([ref]) }],
    ]);
}
