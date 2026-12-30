import { ArrowDownWideNarrowIcon, CheckIcon, RefreshCwIcon, SearchIcon, XIcon, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

const STROKE = 1.5;
/** `/` focuses this input (⌘K opens the command menu instead). */
export const VIEW_FILTER_ID = 'view-filter';
export const toolbarButton =
  'inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-[13px] text-muted-foreground outline-none transition-[color,background-color,scale] duration-100 ease-out hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground active:scale-[0.96] data-[state=open]:bg-muted data-[state=open]:text-foreground disabled:pointer-events-none disabled:opacity-50';
/** Bordered toolbar control (Ledger): filter, sort, refresh. */
const outlineControl =
  'inline-flex h-7 shrink-0 items-center gap-1.5 border border-border bg-background px-2 text-[13px] text-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted focus-visible:border-ring active:scale-[0.96] data-[state=open]:bg-muted disabled:opacity-50';

/**
 * Root-view header (Ledger): icon + title + primary actions, and a toolbar row under it with
 * saved-view tabs on the left and search/sort/refresh on the right (or the selection actions).
 */
export function ViewHeader({
  icon: Icon,
  parents = [],
  title,
  heading,
  titleAddon,
  actions,
  toolbar,
  selecting = false,
}: {
  /** Optional: pages that are not a list of things (Configuración) show the title alone. */
  icon?: LucideIcon;
  parents?: ReactNode[];
  title: string;
  /** What the h1 holds instead of the title: a control that changes it. */
  heading?: ReactNode;
  titleAddon?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  /** The toolbar row holds selection actions: tint it so the mode change reads at a glance. */
  selecting?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <header className="shrink-0 border-b border-border bg-background">
      <div className="flex h-12 items-center gap-3 px-4">
        <nav aria-label={t('shell.breadcrumb')} className="flex min-w-0 items-center gap-2 text-[13px]">
          {Icon && <Icon aria-hidden strokeWidth={STROKE} className="size-4 shrink-0 text-muted-foreground" />}
          {parents.map((p, i) => (
            <Fragment key={i}>
              <span className="shrink-0 text-muted-foreground">{p}</span>
              <span aria-hidden className="text-muted-foreground/60">
                /
              </span>
            </Fragment>
          ))}
          <h1 className={cn('min-w-0 text-[14px] font-semibold', !heading && 'truncate')} title={title}>
            {heading ?? title}
          </h1>
          {titleAddon}
        </nav>
        {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {toolbar && <div className={cn('flex h-11 items-center gap-2 border-t border-border px-3', selecting && 'bg-surface')}>{toolbar}</div>}
    </header>
  );
}

export interface ViewTab {
  id: string;
  label: string;
  count: number;
}

/** Saved views of a table ("All 9", "Recent"…); the active one shows its count. */
export function ViewTabs({ tabs, value, onChange }: { tabs: readonly ViewTab[]; value: string; onChange: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <div role="tablist" aria-label={t('views.savedViews')} className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              'flex h-7 shrink-0 items-center gap-1.5 border px-2.5 text-[13px] whitespace-nowrap outline-none focus-visible:border-ring',
              active ? 'border-border bg-background font-medium text-foreground shadow-[0_1px_0_rgb(0_0_0/0.04)]' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {tab.label}
            {active && <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{formatNumber(tab.count, i18n.language)}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function FilterInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const { t } = useTranslation();
  return (
    <label className="ml-auto flex h-7 w-56 min-w-28 items-center gap-1.5 border border-border bg-background px-2 text-muted-foreground focus-within:border-ring">
      <SearchIcon aria-hidden strokeWidth={STROKE} className="size-4 shrink-0" />
      <span className="sr-only">{t('views.filter')}</span>
      <input
        id={VIEW_FILTER_ID}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onChange('')}
        placeholder={placeholder ?? t('views.filterPlaceholder')}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button type="button" aria-label={t('common.clear')} onClick={() => onChange('')} className="grid size-5 place-items-center hover:text-foreground">
          <XIcon aria-hidden className="size-3.5" />
        </button>
      ) : (
        <kbd aria-hidden className="border border-border px-1 font-sans text-[11px]">
          /
        </kbd>
      )}
    </label>
  );
}

export interface SortState<K extends string> {
  key: K;
  dir: 'asc' | 'desc';
}

export function SortMenu<K extends string>({ options, value, onChange }: { options: { key: K; label: string }[]; value: SortState<K>; onChange: (v: SortState<K>) => void }) {
  const { t } = useTranslation();
  const current = options.find((o) => o.key === value.key)?.label ?? '';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={outlineControl}>
        <ArrowDownWideNarrowIcon aria-hidden strokeWidth={STROKE} className="size-4 text-muted-foreground" />
        {t('views.sort')}
        <span className="text-muted-foreground">· {current}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>{t('views.sort')}</DropdownMenuLabel>
        {options.map((o) => (
          <DropdownMenuItem key={o.key} onSelect={() => onChange({ ...value, key: o.key })}>
            <CheckIcon aria-hidden className={cn('size-3.5', o.key !== value.key && 'invisible')} />
            {o.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {(['asc', 'desc'] as const).map((dir) => (
          <DropdownMenuItem key={dir} onSelect={() => onChange({ ...value, dir })}>
            <CheckIcon aria-hidden className={cn('size-3.5', dir !== value.dir && 'invisible')} />
            {dir === 'asc' ? t('views.ascending') : t('views.descending')}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Re-fetches the view's data; spins while the request is in flight. */
export function RefreshButton({ onRefresh, pending }: { onRefresh: () => void; pending: boolean }) {
  const { t } = useTranslation();
  return (
    <button type="button" aria-label={t('views.refresh')} title={t('views.refresh')} onClick={onRefresh} disabled={pending} className={cn(outlineControl, 'w-7 justify-center px-0')}>
      <RefreshCwIcon aria-hidden strokeWidth={STROKE} className={cn('size-4', pending && 'animate-spin motion-reduce:animate-none')} />
    </button>
  );
}

/** Replaces tabs/search while rows are selected. */
export function SelectionBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div role="toolbar" aria-label={t('views.selected', { count })} className="flex min-w-0 flex-1 items-center gap-1">
      <span className="pr-2 pl-1 text-[13px] font-medium tabular-nums">{t('views.selected', { count })}</span>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      {children}
      <button type="button" onClick={onClear} className={cn(toolbarButton, 'ml-auto')}>
        <XIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        {t('views.clearSelection')}
      </button>
    </div>
  );
}
