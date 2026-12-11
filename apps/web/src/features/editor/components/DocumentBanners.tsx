import { FileWarningIcon, LockIcon } from 'lucide-react';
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
import { Button } from '@/components/ui/button';
import { LEASE_STATES, type LeaseSnapshot } from '@/features/recovery/lib/lease-manager';
import type { DocumentSnapshot } from '@/lib/api-contract';
import { useEditorTabs } from '../editor-context';
import { CONFLICT_KINDS, type DocumentConflict, type DocumentController } from '../lib/document-controller';
import type { EditorSession } from '../lib/editor-session';
import { CompareDialog } from './CompareDialog';

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Read-only banner while another tab holds (or took) the editing lease, with an explicit takeover. */
export function LeaseBanner({ lease, onTakeover }: { lease: LeaseSnapshot; onTakeover: () => Promise<void> }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const elsewhere = lease.state === LEASE_STATES.HELD_ELSEWHERE;
  const lost = lease.state === LEASE_STATES.LOST;
  if (!elsewhere && !lost) return null;
  return (
    <>
      <Alert className="rounded-none border-x-0 border-t-0 py-1.5" role="status">
        <LockIcon aria-hidden />
        <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{lost ? t('docs.lease.lost') : t('docs.lease.heldElsewhere')}</span>
          <Button size="xs" variant="outline" onClick={() => setConfirming(true)}>
            {t('docs.lease.takeover')}
          </Button>
        </AlertDescription>
      </Alert>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('docs.lease.takeoverTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('docs.lease.takeoverWarning')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void onTakeover()}>
              {t('docs.lease.takeoverConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * «The file changed outside the editor» for the active tab (dirty buffer, or
 * a 412 on save): Compare / Reload / Keep mine. Never writes to disk.
 */
export function ConflictBanner({ conflicts, controller, session }: { conflicts: readonly DocumentConflict[]; controller: DocumentController; session: EditorSession }) {
  const { t } = useTranslation();
  const { activePath } = useEditorTabs();
  const [compare, setCompare] = useState<{ path: string; disk: DocumentSnapshot | null; mine: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const conflict = conflicts.find((c) => c.path === activePath) ?? null;
  const others = conflicts.filter((c) => c.path !== activePath);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const openCompare = (path: string) =>
    run(async () => {
      const disk = await controller.loadDisk(path).catch(() => null);
      setCompare({ path, disk, mine: session.getText(path) ?? '' });
    });

  return (
    <>
      {conflict && (
        <Alert className="rounded-none border-x-0 border-t-0 py-1.5" variant="destructive">
          <FileWarningIcon aria-hidden />
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 text-foreground">
            <span>
              {conflict.kind === CONFLICT_KINDS.DELETED
                ? t('docs.conflict.deleted', { name: nameOf(conflict.path) })
                : t('docs.conflict.modified', { name: nameOf(conflict.path) })}
              {conflict.origin && <span className="text-muted-foreground"> · {t('docs.conflict.origin', { origin: conflict.origin })}</span>}
            </span>
            <span className="flex flex-wrap gap-1.5">
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void openCompare(conflict.path)}>
                {t('docs.conflict.compare')}
              </Button>
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void run(() => controller.resolveReload(conflict.path))}>
                {conflict.kind === CONFLICT_KINDS.DELETED ? t('docs.conflict.closeTab') : t('docs.conflict.reload')}
              </Button>
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void run(() => controller.resolveKeepMine(conflict.path))}>
                {t('docs.conflict.keepMine')}
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
      {!conflict && others.length > 0 && (
        <Alert className="rounded-none border-x-0 border-t-0 py-1.5">
          <FileWarningIcon aria-hidden />
          <AlertDescription className="flex flex-wrap items-center gap-x-3">
            <span>{t('docs.conflict.others', { count: others.length })}</span>
            <Button size="xs" variant="outline" onClick={() => session.activate(others[0]!.path)}>
              {t('docs.conflict.show', { name: nameOf(others[0]!.path) })}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <CompareDialog
        open={compare !== null}
        onOpenChange={(open) => !open && setCompare(null)}
        title={t('docs.compare.title', { name: compare ? nameOf(compare.path) : '' })}
        description={t('docs.compare.conflictDescription')}
        leftLabel={t('docs.compare.disk')}
        rightLabel={t('docs.compare.mine')}
        left={compare?.disk?.text ?? null}
        right={compare?.mine ?? ''}
        actions={
          compare
            ? [
                {
                  label: t('docs.conflict.reload'),
                  onSelect: () => void run(() => controller.resolveReload(compare.path)).then(() => setCompare(null)),
                  disabled: busy,
                },
                {
                  label: t('docs.conflict.keepMine'),
                  variant: 'default',
                  onSelect: () => void run(() => controller.resolveKeepMine(compare.path)).then(() => setCompare(null)),
                  disabled: busy,
                },
              ]
            : []
        }
      />
    </>
  );
}
