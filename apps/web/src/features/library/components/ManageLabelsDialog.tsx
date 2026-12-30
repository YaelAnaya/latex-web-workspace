import { Trash2Icon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { toast } from '@/components/app/toast/toast-store';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { collectionTree, parentsFor, TAG_COLORS, TAG_DOT, type TagColor } from '../lib/organise';
import { useCollections, useDeleteCollection, useDeleteTag, useTags, useUpdateCollection, useUpdateTag } from '../organise-api';
import { useLibraryErrorMessage } from '../use-library-error';

const SELECT = 'h-7 min-w-0 border border-input bg-background px-1.5 text-[13px] outline-none focus-visible:border-ring';

/** Rename, move, recolour and delete. A name is saved on Enter or when the field is left. */
export function ManageLabelsDialog({ onClose, returnFocus }: { onClose: () => void; returnFocus: () => void }) {
  const { t } = useTranslation();
  const tree = collectionTree(useCollections().data ?? []);
  const tags = useTags().data ?? [];
  const updateCollection = useUpdateCollection();
  const deleteCollection = useDeleteCollection();
  const updateTag = useUpdateTag();
  const deleteTag = useDeleteTag();
  const errorMessage = useLibraryErrorMessage();
  const onError = (error: unknown) => toast({ tone: 'error', title: t('views.library.organise.failed'), description: errorMessage(error) });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="sm:max-w-xl"
        onCloseAutoFocus={(e) => {
          // The popover that opened it is gone: back to its button.
          e.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('views.library.organise.manageTitle')}</DialogTitle>
          <DialogDescription>{t('views.library.organise.manageDescription')}</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1 text-[13px]">
          {tree.length > 0 && (
            <Section label={t('views.library.organise.collections')}>
              {tree.map((c) => (
                <Row key={c.id} name={c.name} indent={c.depth} onRename={(name, undo) => updateCollection.mutate({ collectionId: c.id, name }, { onError: (e) => (undo(), onError(e)) })} onDelete={() => deleteCollection.mutate(c.id, { onError })}>
                  <select aria-label={t('views.library.organise.inside', { name: c.name })} value={c.parentId ?? ''} onChange={(e) => updateCollection.mutate({ collectionId: c.id, parentId: e.target.value || null }, { onError })} className={cn(SELECT, 'w-40')}>
                    <option value="">{t('views.library.organise.top')}</option>
                    {parentsFor(tree, c.id).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.path}
                      </option>
                    ))}
                  </select>
                </Row>
              ))}
            </Section>
          )}
          {tags.length > 0 && (
            <Section label={t('views.library.organise.tags')}>
              {tags.map((tag) => (
                <Row key={tag.id} name={tag.name} onRename={(name, undo) => updateTag.mutate({ tagId: tag.id, name }, { onError: (e) => (undo(), onError(e)) })} onDelete={() => deleteTag.mutate(tag.id, { onError })}>
                  <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', TAG_DOT[tag.color])} />
                  <select aria-label={t('views.library.organise.colorOf', { name: tag.name })} value={tag.color} onChange={(e) => updateTag.mutate({ tagId: tag.id, color: e.target.value as TagColor }, { onError })} className={cn(SELECT, 'w-[138px]')}>
                    {TAG_COLORS.map((color) => (
                      <option key={color} value={color}>
                        {t(`views.library.organise.colors.${color}`)}
                      </option>
                    ))}
                  </select>
                </Row>
              ))}
            </Section>
          )}
          {tree.length + tags.length === 0 && <p className="py-2 text-muted-foreground">{t('views.library.organise.nothing')}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="not-first:mt-4">
      <h3 className="mb-1 text-[12px] text-muted-foreground">{label}</h3>
      <ul>{children}</ul>
    </section>
  );
}

function Row({ name, indent = 0, onRename, onDelete, children }: { name: string; indent?: number; onRename: (name: string, undo: () => void) => void; onDelete: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const save = () => {
    const next = draft?.trim().replace(/\s+/g, ' ');
    // The typed name stays until the list comes back with it.
    if (next && next !== name) onRename(next, () => setDraft(null));
    else setDraft(null);
  };
  return (
    <li className="flex min-h-9 items-center gap-2" style={{ paddingLeft: indent * 16 }}>
      <Input
        value={draft ?? name}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape' && draft !== null) {
            e.stopPropagation();
            setDraft(null);
          }
        }}
        maxLength={80}
        aria-label={t('views.library.organise.nameOf', { name })}
        className="h-7 min-w-0 flex-1 text-[13px]"
      />
      {children}
      {confirming ? (
        <Button size="sm" variant="destructive" autoFocus onClick={onDelete} onBlur={() => setConfirming(false)}>
          {t('views.library.organise.confirmDelete')}
        </Button>
      ) : (
        <IconButton label={t('views.library.organise.deleteOf', { name })} onClick={() => setConfirming(true)}>
          <Trash2Icon strokeWidth={1.5} />
        </IconButton>
      )}
    </li>
  );
}
