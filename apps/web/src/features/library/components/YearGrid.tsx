import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { cn } from '@/lib/utils';
import { yearBounds, type Years } from '../lib/library-row';

const PAGE = 12;
const RECENT = [3, 5, 10];

/**
 * Publication years as a calendar: one click is a year, two are a range. Years without references are
 * dimmed, and pages without any are skipped.
 */
export function YearGrid({ years: count, value, now, onChange }: { years: ReadonlyMap<number, number>; value: Years | null; now: number; onChange: (years: Years | null) => void }) {
  const { t } = useTranslation();
  // Pages end in the current year, so the first one shows no future years.
  const start = now - PAGE + 1;
  const pageOf = (year: number) => start + Math.floor((year - start) / PAGE) * PAGE;
  const pages = [...new Set([...count.keys()].map(pageOf))].sort((a, b) => a - b);
  const bounds = value && yearBounds(value, now);
  const [chosen, setPage] = useState<number | null>(null);
  const wanted = pageOf(bounds?.[1] ?? now);
  const page = chosen !== null && pages.includes(chosen) ? chosen : pages.includes(wanted) ? wanted : (pages.at(-1) ?? wanted);
  const at = pages.indexOf(page);
  /** First click of a range, waiting for its second. */
  const [first, setFirst] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [lo, hi] = first !== null ? [Math.min(first, over ?? first), Math.max(first, over ?? first)] : (bounds ?? [null, null]);

  const click = (year: number) => {
    if (first === null && lo === year && hi === year) return onChange(null); // the only year chosen: take it back
    setFirst(first === null ? year : null);
    setOver(first === null ? year : null);
    onChange({ op: 'between', from: Math.min(first ?? year, year), to: Math.max(first ?? year, year) });
  };

  return (
    <section role="group" aria-label={t('views.library.filters.year')} className="pb-1.5">
      <div className="flex h-8 items-center pr-1.5 pl-3">
        <h3 className="flex-1 text-[12px] text-muted-foreground">{t('views.library.filters.year')}</h3>
        {pages.length > 1 && (
          <>
            <IconButton label={t('views.library.filters.previousYears')} disabled={at <= 0} onClick={() => setPage(pages[at - 1]!)}>
              <ChevronLeftIcon strokeWidth={1.5} />
            </IconButton>
            <IconButton label={t('views.library.filters.nextYears')} disabled={at >= pages.length - 1} onClick={() => setPage(pages[at + 1]!)}>
              <ChevronRightIcon strokeWidth={1.5} />
            </IconButton>
          </>
        )}
      </div>
      <div className="grid grid-cols-4 px-3" onPointerLeave={() => setOver(first)}>
        {Array.from({ length: PAGE }, (_, i) => page + i).map((year) => {
          const n = count.get(year);
          const edge = year === lo || year === hi;
          const inside = lo !== null && hi !== null && year > lo && year < hi;
          return (
            <button
              key={year}
              type="button"
              disabled={year > now && n === undefined}
              aria-pressed={edge || inside}
              aria-label={t('views.library.filters.yearCount', { year, count: n ?? 0 })}
              onPointerEnter={() => first !== null && setOver(year)}
              onFocus={() => first !== null && setOver(year)}
              onClick={() => click(year)}
              className={cn(
                'grid h-8 place-items-center border-y border-transparent bg-clip-padding tabular-nums outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                edge ? 'bg-primary font-medium text-primary-foreground' : inside ? 'bg-primary/10' : 'hover:bg-muted disabled:hover:bg-transparent',
                !edge && n === undefined && 'text-muted-foreground/60',
              )}
            >
              {year}
            </button>
          );
        })}
      </div>
      <div role="group" aria-label={t('views.library.filters.recentYears')} className="mt-0.5 flex h-8 items-center px-1.5">
        <span className="px-1.5 text-[12px] text-muted-foreground">{t('views.library.filters.last')}</span>
        {RECENT.map((n) => {
          const on = value?.op === 'last' && value.n === n;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setFirst(null);
                setPage(null);
                onChange(on ? null : { op: 'last', n });
              }}
              className="h-7 px-1.5 tabular-nums outline-none hover:bg-muted focus-visible:bg-muted aria-pressed:font-medium aria-pressed:text-primary"
            >
              {t('views.library.filters.years', { count: n })}
            </button>
          );
        })}
      </div>
    </section>
  );
}
