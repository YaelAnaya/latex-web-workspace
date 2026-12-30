import { FolderTreeIcon, PlusIcon, Settings2Icon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PopoverSurface } from '@/components/app/PopoverSurface';
import { toast } from '@/components/app/toast/toast-store';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import type { Reference } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { checkedIn, collectionTree, matches, nextColor, sameName, TAG_DOT, type Checked } from '../lib/organise';
import { useCollections, useCreateCollection, useCreateTag, useOrganise, useTags, type OrganiseChanges } from '../organise-api';
import { useLibraryErrorMessage } from '../use-library-error';
import { ManageLabelsDialog } from './ManageLabelsDialog';

const ROW = 'flex h-7 w-full items-center gap-2.5 px-3 text-left outline-none hover:bg-muted focus-visible:bg-muted';

/** Collections and tags of one reference or of a selection, in one list that also creates what is missing. */
export function OrganisePopover({ references, className }: { references: readonly Reference[]; className?: string }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [managing, setManaging] = useState(false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const collections = useCollections().data ?? [];
  const tags = useTags().data ?? [];
  const organise = useOrganise();
  const createCollection = useCreateCollection();
  const createTag = useCreateTag();
  const errorMessage = useLibraryErrorMessage();
  const referenceIds = references.map((r) => r.id);
  const onError = (error: unknown) => toast({ tone: 'error', title: t('views.library.organise.failed'), description: errorMessage(error) });
  const change = (changes: OrganiseChanges) => organise.mutate({ referenceIds, changes }, { onError });
  const name = query.trim();
  const tree = collectionTree(collections).filter((c) => matches(c.path, query));
  const shownTags = tags.filter((tag) => matches(tag.name, query));
  const busy = createCollection.isPending || createTag.isPending;

  return (
    <>
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setQuery('');
        }}
      >
        <Popover.Trigger ref={trigger} className={className}>
          <FolderTreeIcon aria-hidden strokeWidth={1.5} className="size-4" />
          {t('views.library.organise.title')}
        </Popover.Trigger>
        <PopoverSurface label={t('views.library.organise.title')} className="w-72 text-[13px]">
          <div className="border-b border-border p-2">
            <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} maxLength={80} placeholder={t('views.library.organise.find')} aria-label={t('views.library.organise.find')} className="h-7 text-[13px]" />
          </div>
          <div className="max-h-80 overflow-y-auto py-1.5">
            <Group label={t('views.library.organise.collections')}>
              {tree.map((c) => {
                const checked = checkedIn(references, (r) => r.collections.some((x) => x.id === c.id));
                return (
                  <Item key={c.id} checked={checked} label={c.path} indent={query ? 0 : c.depth} onToggle={() => change(checked === true ? { removeCollectionIds: [c.id] } : { addCollectionIds: [c.id] })}>
                    {query ? c.path : c.name}
                  </Item>
                );
              })}
              {name && !collections.some((c) => !c.parentId && sameName(c.name, name)) && (
                <Create disabled={busy} onClick={() => createCollection.mutate({ name }, { onSuccess: (made) => (setQuery(''), change({ addCollectionIds: [made.id] })), onError })}>
                  {t('views.library.organise.createCollection', { name })}
                </Create>
              )}
              {!name && tree.length === 0 && <Hint>{t('views.library.organise.noCollections')}</Hint>}
            </Group>
            <Group label={t('views.library.organise.tags')}>
              {shownTags.map((tag) => {
                const checked = checkedIn(references, (r) => r.tags.some((x) => x.id === tag.id));
                return (
                  <Item key={tag.id} checked={checked} label={tag.name} onToggle={() => change(checked === true ? { removeTagIds: [tag.id] } : { addTagIds: [tag.id] })}>
                    <span aria-hidden className={cn('mr-2 inline-block size-2 rounded-full', TAG_DOT[tag.color])} />
                    {tag.name}
                  </Item>
                );
              })}
              {name && !tags.some((tag) => sameName(tag.name, name)) && (
                <Create disabled={busy} onClick={() => createTag.mutate({ name, color: nextColor(tags) }, { onSuccess: (made) => (setQuery(''), change({ addTagIds: [made.id] })), onError })}>
                  {t('views.library.organise.createTag', { name })}
                </Create>
              )}
              {!name && shownTags.length === 0 && <Hint>{t('views.library.organise.noTags')}</Hint>}
            </Group>
          </div>
          {collections.length + tags.length > 0 && (
            <button
              type="button"
              className={cn(ROW, 'h-9 border-t border-border text-muted-foreground')}
              onClick={() => {
                setOpen(false);
                setManaging(true);
              }}
            >
              <Settings2Icon aria-hidden strokeWidth={1.5} className="size-4" />
              {t('views.library.organise.manage')}
            </button>
          )}
        </PopoverSurface>
      </Popover.Root>
      {managing && <ManageLabelsDialog onClose={() => setManaging(false)} returnFocus={() => trigger.current?.focus()} />}
    </>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section role="group" aria-label={label} className="pb-1.5">
      <h3 className="flex h-7 items-center px-3 text-[12px] text-muted-foreground">{label}</h3>
      {children}
    </section>
  );
}
function Item({ checked, label, indent = 0, onToggle, children }: { checked: Checked; label: string; indent?: number; onToggle: () => void; children: ReactNode }) {
  return (
    <label className={ROW} style={{ paddingLeft: 12 + indent * 16 }}>
      <Checkbox checked={checked} onCheckedChange={onToggle} aria-label={label} />
      <span title={label} className="min-w-0 flex-1 truncate">
        {children}
      </span>
    </label>
  );
}
function Create({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={ROW}>
      <PlusIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{children}</span>
    </button>
  );
}
const Hint = ({ children }: { children: ReactNode }) => <p className="px-3 py-1 text-pretty text-muted-foreground">{children}</p>;
