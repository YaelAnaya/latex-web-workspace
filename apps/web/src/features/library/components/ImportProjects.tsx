/**
 * The step after an import: the dialog's field becomes a project search, to use what was imported
 * in one or more projects. Type to filter, ↑↓ to move, ↵ (or a click) to use or stop using.
 *
 * There is no outcome line: the field's leading glyph is a check for a moment, then the search
 * glyph, and the live region says the full outcome.
 */
import { useQueryClient } from '@tanstack/react-query';
import { CheckIcon, SearchIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useFilteredProjects } from '@/features/projects/api';
import { cn } from '@/lib/utils';
import { vtName } from '@/lib/view-transition';
import { libraryQueryOptions, useSetUsage } from '../api';
import type { Imported } from '../lib/import-draft';
import { fold } from '../lib/reference';
import { useLibraryErrorMessage } from '../use-library-error';
import { IN_LIST, ROW_GRID, RowList, STROKE } from './ImportRows';

/** How long the check stays before the search glyph. */
const CHECK_MS = 1400;
/** The API's limit of one usage request (`BATCH_MAX`). */
const USAGE_MAX = 500;

/** Two glyphs in one box, crossfaded (opacity, scale, blur): nothing in the row moves. */
function Crossfade({ first, second, showFirst }: { first: ReactNode; second: ReactNode; showFirst: boolean }) {
  const layer = (on: boolean) =>
    cn(
      'col-start-1 row-start-1 flex items-center justify-center transition-[opacity,scale,filter] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-opacity',
      on ? 'scale-100 opacity-100 blur-0' : 'scale-[0.25] opacity-0 blur-[4px]',
    );
  return (
    <span aria-hidden className="grid size-4">
      <span className={layer(showFirst)}>{first}</span>
      <span className={layer(!showFirst)}>{second}</span>
    </span>
  );
}

export interface UsedProject {
  id: string;
  displayName: string;
}

export function ImportProjects({ imported, used, onUsed, onDone }: { imported: Imported; used: UsedProject[]; onUsed: (used: UsedProject[]) => void; onDone: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const errorMessage = useLibraryErrorMessage();
  const projects = useFilteredProjects('active').data ?? [];
  const usage = useSetUsage();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [checked, setChecked] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setChecked(false), CHECK_MS);
    return () => clearTimeout(timer);
  }, []);

  /** The new references are found by key in the library as the import left it; asked once. */
  const ids = useRef<Promise<string[]> | null>(null);
  const referenceIds = () => {
    ids.current ??= (async () => {
      const found = new Set(imported.ids);
      if (imported.keys.length > 0) {
        const wanted = new Set(imported.keys.map(fold));
        const library = await queryClient.fetchQuery({ ...libraryQueryOptions(), staleTime: 0 });
        for (const ref of library) if (wanted.has(fold(ref.citekey))) found.add(ref.id);
      }
      return [...found];
    })().catch((error: unknown) => {
      ids.current = null;
      throw error;
    });
    return ids.current;
  };

  const toggle = async (project: UsedProject) => {
    if (usage.isPending) return;
    const inUse = used.some((p) => p.id === project.id);
    setFailure(null);
    try {
      const all = await referenceIds();
      if (all.length === 0) return;
      for (let i = 0; i < all.length; i += USAGE_MAX) await usage.mutateAsync({ referenceIds: all.slice(i, i + USAGE_MAX), projectId: project.id, used: !inUse });
      onUsed(inUse ? used.filter((p) => p.id !== project.id) : [...used, { id: project.id, displayName: project.displayName }]);
    } catch (error) {
      setFailure(`${t('views.library.toasts.useFailed')}: ${errorMessage(error)}`);
    }
  };

  const matches = projects.filter((p) => fold(p.displayName).includes(fold(query.trim())));
  const at = Math.min(active, Math.max(0, matches.length - 1));
  const current = matches[at];

  return (
    <>
      {/* Same slot and height as the link field: the field morphs into the search. */}
      <div style={vtName('import-field', 'import-morph')} className={cn(ROW_GRID, 'h-16')}>
        <Crossfade showFirst={checked} first={<CheckIcon strokeWidth={2} className="size-4 text-success" />} second={<SearchIcon strokeWidth={STROKE} className="size-4 text-muted-foreground" />} />
        <span className="flex min-w-0 flex-col justify-center gap-0.5">
          <label htmlFor={`${id}-search`} className="text-[12px] leading-4 text-muted-foreground">
            {t('views.library.import.projects.label')}
          </label>
          <input
            id={`${id}-search`}
            autoFocus
            type="text"
            role="combobox"
            aria-expanded={matches.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={current ? `${id}-${current.id}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('views.library.import.projects.placeholder')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (matches.length) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
              } else if (e.key === 'Enter' && current) {
                e.preventDefault();
                void toggle(current);
              }
            }}
            className="h-6 min-w-0 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
          />
        </span>
        <span aria-hidden />
      </div>
      {matches.length === 0 ? (
        /* Outside the listbox: a listbox may only contain options. */
        <p className={cn(ROW_GRID, 'h-10 border-t border-border text-[13px] text-muted-foreground')}>
          <span aria-hidden />
          <span className="truncate">{query.trim() ? t('views.library.import.projects.none', { query: query.trim() }) : t('views.library.actions.noProjects')}</span>
          <span aria-hidden />
        </p>
      ) : (
        <RowList id={`${id}-list`} role="listbox" aria-multiselectable aria-label={t('views.library.import.projects.list')} className="max-h-[min(40vh,240px)] [scrollbar-gutter:auto]">
          {matches.map((p, i) => {
            const inUse = used.some((u) => u.id === p.id);
            return (
              <li
                key={p.id}
                id={`${id}-${p.id}`}
                role="option"
                aria-selected={inUse}
                onMouseMove={() => setActive(i)}
                onClick={() => void toggle(p)}
                className={cn(ROW_GRID, IN_LIST, 'h-10 cursor-default text-[13px]', i === at && 'bg-muted')}
              >
                <span aria-hidden className={cn('flex size-4 items-center justify-center border transition-colors duration-150 ease-out', inUse ? 'border-success bg-success text-background' : 'border-muted-foreground/50')}>
                  {inUse && <CheckIcon strokeWidth={3} className="size-3" />}
                </span>
                <span className="truncate" title={p.displayName}>
                  {p.displayName}
                </span>
                <span aria-hidden className={cn('text-[12px]', inUse ? 'text-success' : i === at ? 'text-muted-foreground' : 'text-transparent')}>
                  {inUse ? t('views.library.import.projects.inUse') : `↵ ${t('views.library.import.projects.use')}`}
                </span>
              </li>
            );
          })}
        </RowList>
      )}
      <div style={vtName('import-footer', 'import-morph')} className={cn(ROW_GRID, 'h-12 border-t border-border bg-muted/50')}>
        <span aria-hidden />
        <p role={failure ? 'alert' : undefined} className="truncate text-[12px] text-error" title={failure ?? undefined}>
          {failure}
        </p>
        <Button type="button" onClick={onDone} style={vtName('import-primary', 'import-morph')}>
          {t('views.library.import.projects.done')}
        </Button>
      </div>
    </>
  );
}
