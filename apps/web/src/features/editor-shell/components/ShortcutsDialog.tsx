import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { SHORTCUT_GROUPS, SHORTCUT_LABELS } from '../shortcuts';

/** Every keyboard shortcut of the editor, grouped by task. */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(40rem,calc(100dvh-2rem))] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b border-border p-4">
          <DialogTitle>{t('shortcuts.title')}</DialogTitle>
          <DialogDescription>{t('shortcuts.description')}</DialogDescription>
        </DialogHeader>
        <div tabIndex={0} role="region" aria-label={t('shortcuts.title')} className="min-h-0 flex-1 overflow-y-auto p-4 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring sm:columns-2 sm:gap-8">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.id} className="mb-5 break-inside-avoid">
              <h3 className="mb-1 text-[13px] font-medium">{t(`shortcuts.groups.${group.id}`)}</h3>
              <dl>
                {group.items.map((id) => (
                  <div key={id} className="flex min-h-7 items-center justify-between gap-4 text-[13px]">
                    <dt className="min-w-0 text-muted-foreground">{t(`shortcuts.${id}`)}</dt>
                    <dd className="shrink-0">
                      <Kbd>{SHORTCUT_LABELS[id]()}</Kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
