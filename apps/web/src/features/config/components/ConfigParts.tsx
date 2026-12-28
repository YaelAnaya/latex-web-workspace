import { SearchIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { VIEW_FILTER_ID } from '@/features/shell/ViewHeader';
import { cn } from '@/lib/utils';
import type { ConfigSection, ConfigSetting } from '../use-config-sections';

/** Settings filter: `/` focuses it (the app's view-filter shortcut), Esc clears it. */
export function ConfigSearch({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  const { t } = useTranslation();
  return (
    <label className={cn('flex h-8 items-center gap-2 border border-input bg-background px-2 text-muted-foreground focus-within:border-ring', className)}>
      <SearchIcon aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0" />
      <input
        id={VIEW_FILTER_ID}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            onChange('');
          }
        }}
        placeholder={t('views.config.search')}
        aria-label={t('views.config.search')}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {!value && (
        <kbd aria-hidden className="font-mono text-[11px] text-muted-foreground/80">
          /
        </kbd>
      )}
    </label>
  );
}

/** One setting: label and description, with its control on the right or its body underneath. */
export function SettingRow({ setting }: { setting: ConfigSetting }) {
  return (
    <div className={cn('border-b border-border/70 py-3.5', setting.control && 'flex items-center justify-between gap-6')}>
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{setting.label}</div>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground text-pretty">{setting.description}</p>
      </div>
      {setting.control && <div className="shrink-0">{setting.control}</div>}
      {setting.body && <div className="mt-4">{setting.body}</div>}
    </div>
  );
}

/** A section page: title and summary (no icon: the index already carries it), then its settings. */
export function SectionView({ section }: { section: ConfigSection }) {
  return (
    <section aria-labelledby={`config-${section.id}-title`}>
      <h2 id={`config-${section.id}-title`} className="text-[17px] leading-tight font-semibold text-balance">
        {section.title}
      </h2>
      <p className="mt-1 mb-6 text-[13px] text-muted-foreground text-pretty">{section.summary}</p>
      <div className="border-t border-border">
        {section.settings.map((s) => (
          <SettingRow key={s.label} setting={s} />
        ))}
      </div>
    </section>
  );
}

/** Search mode: every matching setting, grouped under its section, with a way into the section. */
export function SearchResults({ query, matches, onOpen }: { query: string; matches: ConfigSection[]; onOpen: (section: ConfigSection) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-8">
      <p role="status" className="text-[12.5px] text-muted-foreground">
        {matches.length === 0 ? t('views.config.noResults', { query: query.trim() }) : t('views.config.results', { query: query.trim() })}
      </p>
      {matches.map((section) => (
        <section key={section.id} aria-label={section.title}>
          <div className="mb-1 flex items-center justify-between text-[12px] text-muted-foreground">
            <h2>{section.title}</h2>
            <button type="button" onClick={() => onOpen(section)} className="outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline">
              {t('views.config.openSection', { section: section.title })}
            </button>
          </div>
          <div className="border-t border-border">
            {section.settings.map((s) => (
              <SettingRow key={s.label} setting={s} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
