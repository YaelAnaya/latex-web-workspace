import { BracesIcon, CheckIcon, ClipboardCopyIcon, DownloadIcon, ExternalLinkIcon, FolderInputIcon, PanelRightOpenIcon, StarIcon, Trash2Icon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { withSeparators, type MenuEntry } from '@/components/app/menu/menu-entries';
import { toast } from '@/components/app/toast/toast-store';
import { useFilteredProjects } from '@/features/projects/api';
import type { Project, Reference } from '@/lib/api-contract';
import { useOrganise } from './organise-api';
import { downloadLibraryExport, useSetUsage } from './api';
import type { LibraryRow } from './lib/library-row';
import { useLibraryErrorMessage } from './use-library-error';
import type { ProposalDecisions } from './use-proposal-decisions';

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

/** Copies `text` and says so. */
export function useCopyText() {
  return (text: string, title: string) => void navigator.clipboard?.writeText(text).then(() => toast({ tone: 'info', title }));
}

interface MenuTarget {
  selected: readonly LibraryRow[];
  onOpen: (row: LibraryRow) => void;
  onDelete: (refs: Reference[]) => void;
  decisions: ProposalDecisions;
}

/**
 * Actions of a row, shared by its ••• menu, its right-click menu and the detail pane. On a selected
 * row they act on the whole selection, like the selection bar.
 */
export function useRowMenu({ selected, onOpen, onDelete, decisions }: MenuTarget) {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active').data ?? [];
  const use = useUseInProject();
  const exportRefs = useExportReferences();
  const copy = useCopyText();
  const organise = useOrganise();
  const errorMessage = useLibraryErrorMessage();
  return (row: LibraryRow): MenuEntry[] => {
    const rows = selected.some((r) => r.id === row.id) ? selected : [row];
    const count = rows.length;
    const many: MenuEntry[] = count > 1 ? [{ type: 'label', id: 'count', label: t('views.selected', { count }) }] : [];
    const { url } = row;
    const one: MenuEntry[] =
      count > 1
        ? []
        : [
            { type: 'item', id: 'details', label: t('views.library.actions.details'), icon: PanelRightOpenIcon, onSelect: () => onOpen(row) },
            ...(url ? [{ type: 'item' as const, id: 'article', label: t('views.library.actions.article'), icon: ExternalLinkIcon, onSelect: () => void window.open(url, '_blank', 'noreferrer') }] : []),
          ];
    const copies: MenuEntry[] = [
      {
        type: 'item',
        id: 'copy',
        label: t('views.library.actions.copyKey', { count }),
        icon: ClipboardCopyIcon,
        onSelect: () => copy(rows.map((r) => r.citekey).join(', '), t('views.library.toasts.keyCopied', { count, key: row.citekey })),
      },
      { type: 'item', id: 'bibtex', label: t('views.library.actions.copyBibtex'), icon: BracesIcon, onSelect: () => copy(rows.map((r) => r.bibtex.trim()).join('\n\n') + '\n', t('views.library.toasts.bibtexCopied', { count })) },
    ];
    if (row.kind === 'proposal') {
      const pending = rows.flatMap((r) => (r.kind === 'proposal' && r.proposal.status === 'pending' ? [r.proposal] : []));
      const only = pending.length === 1 ? pending[0]! : null;
      const ids = pending.map((p) => p.id);
      return withSeparators([
        many,
        one,
        copies,
        pending.length === 0
          ? []
          : [
              // A match is resolved in the detail, where both articles can be compared.
              ...(only?.match ? [] : [{ type: 'item' as const, id: 'accept', label: t('views.library.proposals.accept'), icon: CheckIcon, onSelect: () => (only ? decisions.accept(only) : decisions.decideMany('accept', ids)) }]),
              { type: 'item', id: 'reject', label: t('views.library.proposals.reject'), icon: XIcon, onSelect: () => (only ? decisions.dismiss(only) : decisions.decideMany('reject', ids)) },
            ],
      ]);
    }
    const refs = rows.flatMap((r) => (r.kind === 'reference' ? [r.reference] : []));
    return withSeparators([
      many,
      one,
      [
        {
          type: 'sub',
          id: 'use',
          label: t('views.library.actions.useInProject'),
          icon: FolderInputIcon,
          empty: t('views.library.actions.noProjects'),
          entries: projects.map((p) => ({ type: 'item' as const, id: p.id, label: p.displayName, onSelect: () => use.run(refs, p) })),
        },
      ],
      [
        {
          type: 'item',
          id: 'favorite',
          label: t(refs.every((r) => r.favorite) ? 'views.library.organise.unmarkFavorite' : 'views.library.organise.markFavorite'),
          icon: StarIcon,
          onSelect: () =>
            organise.mutate(
              { referenceIds: refs.map((r) => r.id), changes: { favorite: !refs.every((r) => r.favorite) } },
              { onError: (error) => toast({ tone: 'error', title: t('views.library.organise.failed'), description: errorMessage(error) }) },
            ),
        },
      ],
      [...copies, { type: 'item', id: 'export', label: t('views.library.actions.export'), icon: DownloadIcon, onSelect: () => exportRefs(refs) }],
      [{ type: 'item', id: 'delete', label: t('views.library.actions.delete'), icon: Trash2Icon, destructive: true, onSelect: () => onDelete(refs) }],
    ]);
  };
}
