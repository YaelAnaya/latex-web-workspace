import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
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
import type { Reference } from '@/lib/api-contract';
import { useDeleteReferences } from '../api';

/** Confirmation for deleting references from the library (their projects' `pliego.bib` is regenerated). */
export function ConfirmDeleteReferences({ references, onClose, onDeleted }: { references: Reference[] | null; onClose: () => void; onDeleted?: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const remove = useDeleteReferences();
  const count = references?.length ?? 0;
  // One reference: say how many projects lose it (the count of distinct projects is unknown for several).
  const projects = count === 1 ? references![0]!.projectCount : 0;
  const run = () => {
    if (!references) return;
    const ids = references.map((r) => r.id);
    remove.mutate(ids, {
      onSuccess: (failed) => {
        const deleted = ids.filter((id) => !failed.includes(id));
        if (deleted.length) toast({ tone: 'success', title: t('views.library.toasts.deleted', { count: deleted.length }) });
        if (failed.length) toast({ tone: 'error', title: t('views.library.toasts.deleteFailed', { count: failed.length }) });
        onDeleted?.(deleted);
      },
      onSettled: onClose,
    });
  };
  return (
    <AlertDialog open={!!references} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('views.library.delete.title', { count, key: references?.[0]?.citekey ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>
            {projects > 0 && <>{t('views.library.delete.inUse', { count: projects })} </>}
            {t('views.library.delete.description', { count })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={run}>
            {t('views.library.delete.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
