import { getRouteApi } from '@tanstack/react-router';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfigSearch, SearchResults, SectionView } from '@/features/config/components/ConfigParts';
import { CONFIG_SECTIONS, filterSections, isConfigSection, type ConfigSectionId } from '@/features/config/lib/sections';
import { useConfigSections } from '@/features/config/use-config-sections';
import { ViewHeader } from '@/features/shell/ViewHeader';
import '@/features/config/components/config.css';

const route = getRouteApi('/app/shell/config');

/**
 * /config (Panel): an index of sections on the left and one section at a time on the right,
 * like macOS System Settings. The section lives in `?s=`; switching is instant (↑/↓ walk the
 * index); a search lists every matching setting, grouped by section.
 */
export function ConfigPage() {
  const { t } = useTranslation();
  const sections = useConfigSections();
  const { s } = route.useSearch();
  const navigate = route.useNavigate();
  const [query, setQuery] = useState('');
  const nav = useRef<HTMLElement>(null);
  // Parent routes pass the raw search through, so an unknown `s` can still reach here.
  const selected: ConfigSectionId = isConfigSection(s) ? s : CONFIG_SECTIONS[0];
  const section = sections.find((x) => x.id === selected)!;
  const searching = query.trim() !== '';
  const matches = filterSections(sections, query);

  const select = (id: ConfigSectionId) => void navigate({ search: { s: id }, replace: true });
  const open = (id: ConfigSectionId) => {
    select(id);
    setQuery('');
  };

  const onNavKey = (e: KeyboardEvent<HTMLElement>) => {
    const i = CONFIG_SECTIONS.indexOf(selected);
    const last = CONFIG_SECTIONS.length - 1;
    const target = e.key === 'ArrowDown' ? (i + 1) % (last + 1) : e.key === 'ArrowUp' ? (i + last) % (last + 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (target === null) return;
    e.preventDefault();
    const next = CONFIG_SECTIONS[target]!;
    select(next);
    nav.current?.querySelector<HTMLElement>(`[data-section="${next}"]`)?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader title={t('views.config.title')} />
      <div className="grid min-h-0 flex-1 grid-cols-[15rem_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col gap-3 border-r border-border bg-surface py-4">
          <ConfigSearch value={query} onChange={setQuery} className="mx-3" />
          <nav ref={nav} aria-label={t('views.config.sectionsLabel')} onKeyDown={onNavKey} className="config-scroll-fade min-h-0 overflow-y-auto px-3 [scrollbar-width:none]">
            <ul className="flex flex-col gap-px">
              {sections.map(({ id, icon: Icon, title }) => {
                const count = matches.find((m) => m.id === id)?.settings.length ?? 0;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      data-section={id}
                      tabIndex={selected === id ? 0 : -1}
                      aria-current={!searching && selected === id ? 'page' : undefined}
                      data-dim={searching && count === 0 ? '' : undefined}
                      onClick={() => open(id)}
                      className="group flex h-10 w-full items-center gap-2.5 px-2.5 text-left text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current]:bg-background aria-[current]:text-foreground aria-[current]:shadow-[inset_2px_0_0_var(--foreground),0_0_0_1px_var(--border)] data-[dim]:opacity-40"
                    >
                      <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      {searching && count > 0 && (
                        <span className="font-mono text-[11px] tabular-nums">
                          {count}
                          <span className="sr-only"> {t('views.config.matches', { count })}</span>
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          <p className="mt-auto px-5 text-[11.5px] leading-snug text-muted-foreground text-pretty">{t('views.config.description')}</p>
        </aside>
        <main id="main" tabIndex={-1} className="config-scroll-fade relative min-h-0 overflow-y-auto">
          <div className="max-w-2xl px-10 pt-8 pb-24">
            {searching ? <SearchResults query={query} matches={matches} onOpen={(m) => open(m.id)} /> : <SectionView key={section.id} section={section} />}
          </div>
        </main>
      </div>
    </div>
  );
}
