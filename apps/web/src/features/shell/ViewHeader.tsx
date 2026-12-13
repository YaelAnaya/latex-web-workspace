import { ArrowDownWideNarrowIcon, CheckIcon, ListFilterIcon, XIcon, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

const STROKE = 1.5;
export const toolbarButton =
  'inline-flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-[13px] text-muted-foreground outline-none transition-[color,background-color,scale] duration-100 ease-out hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground active:scale-[0.96] data-[state=open]:bg-muted data-[state=open]:text-foreground disabled:pointer-events-none disabled:opacity-50';

/**
 * Root-view header (ref 11): breadcrumb + title on the left, primary actions on the right, and an
 * optional toolbar row (filter, sort, selection actions) under it.
 */
export function ViewHeader({
  icon: Icon,
  parents = [],
  title,
  titleAddon,
  actions,
  toolbar,
}: {
  icon: LucideIcon;
  parents?: ReactNode[];
  title: string;
  titleAddon?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <header className="shrink-0 border-b border-border bg-background">
      <div className="flex h-12 items-center gap-3 px-4">
        <nav aria-label={t('shell.breadcrumb')} className="flex min-w-0 items-center gap-2 text-[13px]">
          <Icon aria-hidden strokeWidth={STROKE} className="size-4 shrink-0 text-muted-foreground" />
          {parents.map((p, i) => (
            <Fragment key={i}>
              <span className="truncate text-muted-foreground">{p}</span>
              <span aria-hidden className="text-muted-foreground/60">
                /
              </span>
            </Fragment>
          ))}
          <h1 className="truncate text-[14px] font-semibold text-balance">{title}</h1>
          {titleAddon}
        </nav>
        {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {toolbar && <div className="flex h-11 items-center gap-1 border-t border-border px-2">{toolbar}</div>}
    </header>
  );
}

export function FilterInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const { t } = useTranslation();
  return (
    <label className="flex h-8 w-64 min-w-0 items-center gap-1.5 px-2.5 text-muted-foreground focus-within:bg-muted hover:bg-muted">
      <ListFilterIcon aria-hidden strokeWidth={STROKE} className="size-4 shrink-0" />
      <span className="sr-only">{t('views.filter')}</span>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onChange('')}
        placeholder={placeholder ?? t('views.filterPlaceholder')}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" aria-label={t('common.clear')} onClick={() => onChange('')} className="grid size-5 place-items-center hover:text-foreground">
          <XIcon aria-hidden className="size-3.5" />
        </button>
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
      <DropdownMenuTrigger className={toolbarButton}>
        <ArrowDownWideNarrowIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        {t('views.sort')}
        <span className="text-foreground">· {current}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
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

/** Replaces filter/sort while rows are selected. */
export function SelectionBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div role="toolbar" aria-label={t('views.selected', { count })} className="flex min-w-0 flex-1 items-center gap-1">
      <span className="px-2.5 text-[13px] font-medium tabular-nums">{t('views.selected', { count })}</span>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      {children}
      <button type="button" onClick={onClear} className={cn(toolbarButton, 'ml-auto')}>
        <XIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        {t('views.clearSelection')}
      </button>
    </div>
  );
}
