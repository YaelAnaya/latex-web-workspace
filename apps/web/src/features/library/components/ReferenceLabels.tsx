import { StarIcon, XIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
import type { Reference } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { collectionTree, READING_STATES, TAG_DOT, type ReadingState } from '../lib/organise';
import { useCollections, useOrganise, type OrganiseChanges } from '../organise-api';
import { useLibraryErrorMessage } from '../use-library-error';
import { OrganisePopover } from './OrganisePopover';

/** How the person organised the reference: favourite, reading state, collections and tags. */
export function ReferenceLabels({ reference: ref }: { reference: Reference }) {
  const { t } = useTranslation();
  const organise = useOrganise();
  const errorMessage = useLibraryErrorMessage();
  const paths = new Map(collectionTree(useCollections().data ?? []).map((c) => [c.id, c.path]));
  const change = (changes: OrganiseChanges) =>
    organise.mutate({ referenceIds: [ref.id], changes }, { onError: (error) => toast({ tone: 'error', title: t('views.library.organise.failed'), description: errorMessage(error) }) });
  return (
    <section aria-label={t('views.library.organise.section')} className="mt-3 grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 border-t border-border pt-2 text-[13px]">
      <h4 className="pt-1.5 leading-5 text-muted-foreground">{t('views.library.organise.section')}</h4>
      <div className="min-w-0">
        <div className="-ml-2 flex h-8 items-center gap-1">
          <button type="button" aria-pressed={ref.favorite} disabled={organise.isPending} onClick={() => change({ favorite: !ref.favorite })} className="inline-flex h-8 items-center gap-1.5 px-2 outline-none hover:bg-muted focus-visible:bg-muted">
            <StarIcon aria-hidden strokeWidth={1.5} className={cn('size-4', ref.favorite ? 'fill-current text-warning' : 'text-muted-foreground')} />
            {t('views.library.organise.favorite')}
          </button>
          <select aria-label={t('views.library.organise.reading')} value={ref.readingState} disabled={organise.isPending} onChange={(e) => change({ readingState: e.target.value as ReadingState })} className="h-7 border border-input bg-background px-1.5 outline-none focus-visible:border-ring">
            {READING_STATES.map((state) => (
              <option key={state} value={state}>
                {t(`views.library.organise.states.${state}`)}
              </option>
            ))}
          </select>
        </div>
        {ref.collections.length + ref.tags.length > 0 && (
          <ul className="flex flex-wrap gap-1.5 py-1">
            {ref.collections.map((c) => (
              <Chip key={c.id} name={paths.get(c.id) ?? c.name} onRemove={() => change({ removeCollectionIds: [c.id] })} />
            ))}
            {ref.tags.map((tag) => (
              <Chip key={tag.id} name={tag.name} mark={<span aria-hidden className={cn('size-2 shrink-0 rounded-full', TAG_DOT[tag.color])} />} onRemove={() => change({ removeTagIds: [tag.id] })} />
            ))}
          </ul>
        )}
        <OrganisePopover references={[ref]} className="-ml-2 inline-flex h-8 items-center gap-1.5 px-2 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted data-[state=open]:bg-muted" />
      </div>
    </section>
  );
}

function Chip({ name, mark, onRemove }: { name: string; mark?: ReactNode; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <li className="inline-flex h-6 max-w-full items-center gap-1.5 border border-border bg-surface pl-2">
      {mark}
      <span className="truncate" title={name}>
        {name}
      </span>
      <button type="button" aria-label={t('views.library.organise.removeFrom', { name })} onClick={onRemove} className="flex h-full items-center px-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:bg-muted">
        <XIcon aria-hidden strokeWidth={1.5} className="size-3" />
      </button>
    </li>
  );
}
