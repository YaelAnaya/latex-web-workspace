import { ChevronDownIcon, ListFilterIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PopoverSurface } from '@/components/app/PopoverSurface';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { ProposalStatus } from '../api';
import type { FilterOption, ListField } from '../lib/library-row';
import type { ReadingState } from '../lib/organise';
import { LIBRARY_VIEWS, type LibraryView } from '../lib/library-search';
import { useEntryType } from '../use-entry-type';
import type { LibraryState } from './use-library-state';
import { YearGrid } from './YearGrid';

const CONTROL = 'inline-flex h-7 shrink-0 items-center gap-1.5 border border-border bg-background px-2 text-[13px] outline-none hover:bg-muted focus-visible:border-ring data-[state=open]:bg-muted';
const STATUSES: readonly ProposalStatus[] = ['pending', 'accepted', 'rejected'];

export function ViewMenu({ state }: { state: LibraryState }) {
  const { t } = useTranslation();
  const label = (v: LibraryView) => t(v === 'proposals' ? 'views.library.proposals.title' : `views.library.tabs.${v}`);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(CONTROL, 'font-medium')} aria-label={t('views.library.viewLabel', { view: label(state.view) })}>
        {label(state.view)}
        <span className="font-normal text-muted-foreground tabular-nums">{state.viewCount(state.view)}</span>
        <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuRadioGroup value={state.view} onValueChange={(v) => state.setView(v as LibraryView)}>
          {LIBRARY_VIEWS.map((v) => (
            <DropdownMenuRadioItem key={v} value={v}>
              <span className="flex-1">{label(v)}</span>
              <span className="text-[12px] text-muted-foreground tabular-nums">{state.viewCount(v)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One control for any number of filters: outside it, a filter only shows as this count and a mark on its column. */
export function FilterMenu({ state }: { state: LibraryState }) {
  const { t } = useTranslation();
  const n = state.activeCount;
  return (
    <Popover.Root>
      <Popover.Trigger className={CONTROL}>
        <ListFilterIcon aria-hidden strokeWidth={1.5} className={cn('size-4', n > 0 ? 'text-primary' : 'text-muted-foreground')} />
        {t('views.library.filters.title')}
        {n > 0 && <span className="font-medium text-primary tabular-nums">{n}</span>}
      </Popover.Trigger>
      <PopoverSurface label={t('views.library.filters.title')} className="max-w-[calc(100vw-24px)]">
        {state.view === 'proposals' && <StatusRadios state={state} />}
        <Groups state={state} />
        <div className="flex h-10 items-center border-t border-border pr-1.5 pl-3">
          <span aria-live="polite" className="flex-1 text-[12px] text-muted-foreground tabular-nums">
            {t('views.library.filters.result', { shown: state.rows.length, total: state.total })}
          </span>
          <button type="button" disabled={n === 0} onClick={state.clearFilters} className="h-7 px-1.5 outline-none hover:bg-muted focus-visible:bg-muted disabled:text-muted-foreground/60 disabled:hover:bg-transparent">
            {t('views.library.filters.clear')}
          </button>
        </div>
      </PopoverSurface>
    </Popover.Root>
  );
}

function StatusRadios({ state }: { state: LibraryState }) {
  const { t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={t('views.library.filters.status')} className="grid grid-cols-3 border-b border-border">
      {STATUSES.map((status) => (
        <label
          key={status}
          className="relative flex h-9 items-center justify-center not-first:border-l not-first:border-border hover:bg-muted has-checked:font-medium has-checked:after:absolute has-checked:after:inset-x-0 has-checked:after:-bottom-px has-checked:after:h-0.5 has-checked:after:bg-primary has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring"
        >
          <input type="radio" name="proposal-status" className="sr-only" checked={state.status === status} onChange={() => state.setStatus(status)} />
          {t(`views.library.proposals.status.${status}`)}
        </label>
      ))}
    </div>
  );
}

/** Two columns of groups, one when the other has nothing, and a sentence when neither does. */
function Groups({ state }: { state: LibraryState }) {
  const { t } = useTranslation();
  const list = (field: ListField) => state.options[field] && <ValueGroup key={field} field={field} options={state.options[field]} chosen={state.filters.values[field]} onToggle={(value) => state.toggleValue(field, value)} />;
  const columns: ReactNode[][] =
    state.view === 'proposals'
      ? [
          [list('session'), list('relevance'), list('collection')],
          [list('review'), list('fullText')],
        ]
      : [[list('collection'), list('tag'), list('project')], [list('reading'), list('type'), state.years && <YearGrid key="years" years={state.years} value={state.filters.years} now={state.now} onChange={state.setYears} />]];
  const shown = columns.map((groups) => groups.filter(Boolean)).filter((groups) => groups.length > 0);
  if (shown.length === 0) return <p className="w-[320px] p-3 text-pretty text-muted-foreground">{t('views.library.filters.nothing')}</p>;
  return (
    <div className={cn('grid max-h-[calc(100vh-220px)] overflow-y-auto', shown.length === 2 ? 'w-[536px] grid-cols-2' : 'w-[320px]')}>
      {shown.map((groups, i) => (
        <div key={i} className="min-w-0 py-1.5 not-first:border-l not-first:border-border">
          {groups}
        </div>
      ))}
    </div>
  );
}

function ValueGroup({ field, options, chosen, onToggle }: { field: ListField; options: readonly FilterOption[]; chosen: ReadonlySet<string>; onToggle: (value: string) => void }) {
  const { t } = useTranslation();
  const typeLabel = useEntryType();
  const label = ({ value, name }: FilterOption) => {
    if (field === 'type') return typeLabel(value);
    if (field === 'reading') return t(`views.library.organise.states.${value as ReadingState}`);
    if (field === 'review') return t(`views.library.filters.reviews.${value as 'match' | 'unverified'}`);
    if (field === 'fullText') return t(`views.library.proposals.fullText.${value as 'open' | 'subscription' | 'unavailable'}`);
    return name || value;
  };
  return (
    <section role="group" aria-label={t(`views.library.filters.${field}`)} className="pb-1.5">
      <h3 className="flex h-8 items-center px-3 text-[12px] text-muted-foreground">{t(`views.library.filters.${field}`)}</h3>
      {options.map((option) => (
        <label key={option.value} className="flex h-7 items-center gap-2.5 px-3 hover:bg-muted">
          <Checkbox checked={chosen.has(option.value)} onCheckedChange={() => onToggle(option.value)} />
          <span title={label(option)} className={cn('min-w-0 flex-1 truncate', option.count === 0 && 'text-muted-foreground')}>
            {label(option)}
          </span>
          <span className="text-[12px] text-muted-foreground tabular-nums">{option.count}</span>
        </label>
      ))}
    </section>
  );
}
