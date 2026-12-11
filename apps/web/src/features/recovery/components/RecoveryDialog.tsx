import { HistoryIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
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
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CompareDialog } from '@/features/editor/components/CompareDialog';
import type { RecoverableDraft, RecoveryController } from '../use-recovery';

const formatTime = (iso: string, language: string) => {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
};

/**
 * «We found unsaved changes from your previous session» — one row per draft
 * with Restore / Compare / Discard. "Later" keeps every draft (banner stays).
 */
export function RecoveryDialog({ recovery, readOnly }: { recovery: RecoveryController; readOnly: boolean }) {
  const { t, i18n } = useTranslation();
  const [confirmDiscard, setConfirmDiscard] = useState<RecoverableDraft | null>(null);
  const { drafts, compare } = recovery;

  return (
    <>
      <Dialog open={recovery.dialogOpen && compare === null} onOpenChange={recovery.setDialogOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('docs.recovery.title')}</DialogTitle>
            <DialogDescription>{t('docs.recovery.description')}</DialogDescription>
          </DialogHeader>
          {readOnly && <p className="text-[12px] text-warning">{t('docs.recovery.readOnly')}</p>}
          <ul className="flex max-h-[50vh] flex-col divide-y divide-border overflow-auto rounded-md border border-border" aria-label={t('docs.recovery.listLabel')}>
            {drafts.map((draft) => (
              <li key={draft.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-draft-source={draft.source}>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-[13px]" title={draft.path}>
                    {draft.path}
                  </p>
                  <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
                    <span>{formatTime(draft.updatedAt, i18n.language)}</span>
                    <Badge variant={draft.matchesDisk ? 'secondary' : 'outline'} className="h-4 px-1 text-[11px]">
                      {draft.matchesDisk ? t('docs.recovery.baseMatches') : t('docs.recovery.baseDiffers')}
                    </Badge>
                    {draft.source === 'local' && (
                      <Badge variant="outline" className="h-4 px-1 text-[11px]">
                        {t('docs.recovery.local')}
                      </Badge>
                    )}
                    {draft.source === 'server' && recovery.pendingPaths.includes(draft.path) && (
                      <Badge variant="outline" className="h-4 px-1 text-[11px] text-warning">
                        {t('docs.recovery.blocking')}
                      </Badge>
                    )}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant={draft.matchesDisk ? 'default' : 'outline'}
                    disabled={readOnly || recovery.busy !== null}
                    onClick={() => (draft.matchesDisk ? void recovery.restore(draft) : void recovery.openCompare(draft))}
                  >
                    {t('docs.recovery.restore')}
                  </Button>
                  <Button size="sm" variant="outline" disabled={recovery.busy !== null} onClick={() => void recovery.openCompare(draft)}>
                    {t('docs.recovery.compare')}
                  </Button>
                  <Button size="sm" variant="destructive" disabled={recovery.busy !== null} onClick={() => setConfirmDiscard(draft)}>
                    {t('docs.recovery.discard')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => recovery.setDialogOpen(false)}>
              {t('docs.recovery.later')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CompareDialog
        open={compare !== null}
        onOpenChange={(open) => !open && recovery.closeCompare()}
        title={t('docs.compare.title', { name: compare?.draft.path ?? '' })}
        description={compare && !compare.draft.matchesDisk ? t('docs.recovery.compareDiffers') : t('docs.recovery.compareDescription')}
        leftLabel={t('docs.compare.disk')}
        rightLabel={t('docs.compare.draft')}
        left={compare?.disk?.text ?? null}
        right={compare?.draftText ?? ''}
        actions={
          compare
            ? [
                { label: t('docs.recovery.discard'), variant: 'destructive', onSelect: () => setConfirmDiscard(compare.draft), disabled: recovery.busy !== null },
                {
                  label: t('docs.recovery.restoreIntoEditor'),
                  variant: 'default',
                  onSelect: () => void recovery.restore(compare.draft),
                  disabled: readOnly || recovery.busy !== null,
                },
              ]
            : []
        }
      />

      <AlertDialog open={confirmDiscard !== null} onOpenChange={(open) => !open && setConfirmDiscard(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('docs.recovery.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('docs.recovery.discardDescription', { path: confirmDiscard?.path ?? '' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirmDiscard) void recovery.discard(confirmDiscard);
                setConfirmDiscard(null);
              }}
            >
              {t('docs.recovery.discard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Persistent banner while drafts remain unresolved («Review / Later»). */
export function RecoveryBanner({ recovery }: { recovery: RecoveryController }) {
  const { t } = useTranslation();
  if (recovery.drafts.length === 0 || recovery.dialogOpen) return null;
  return (
    <Alert className="rounded-none border-x-0 border-t-0 py-1.5" role="status">
      <HistoryIcon aria-hidden />
      <AlertDescription className="flex flex-wrap items-center gap-x-3">
        <span>{t('recovery.found', { count: recovery.drafts.length })}</span>
        {recovery.pendingPaths.length > 0 && (
          <span>{t('recovery.pendingEdits', { count: recovery.pendingPaths.length, name: recovery.pendingPaths[0] })}</span>
        )}
        <Button size="xs" variant="outline" onClick={() => recovery.setDialogOpen(true)}>
          {t('docs.recovery.review')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
