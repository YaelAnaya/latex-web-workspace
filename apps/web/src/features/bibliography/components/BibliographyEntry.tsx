import { ExternalLinkIcon, LibraryBigIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { formatCitation, type CiteCommand } from '../lib/citation';
import { formatAuthors, periodAfter, plainText, withPeriod } from '../lib/format';
import type { Group } from '../lib/list';
import type { BibRecord } from '../lib/merge';

/** Where the virtualizer put an item: absolutely positioned, or (the current group's header) sticky. */
export interface Placement {
  index: number;
  start: number;
  sticky: boolean;
}

/** Ref callback that reports the item's rendered height to the virtualizer. */
type Measure = (node: HTMLElement | null) => void;

function placementStyle({ start, sticky }: Placement): CSSProperties {
  return sticky
    ? { position: 'sticky', top: 0, zIndex: 20 }
    : { position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${start}px)` };
}

export function GroupHeader({ group, count, placement, measure }: { group: Group; count: number; placement: Placement; measure: Measure }) {
  const { t } = useTranslation();
  return (
    <li
      ref={measure}
      // Visual group label only: a list may own only list items (axe aria-required-children); the
      // windowed list announces position and total on each entry instead.
      aria-hidden="true"
      data-index={placement.index}
      data-kind="header"
      style={placementStyle(placement)}
      className="flex h-7 items-center justify-between border-b border-border bg-background/95 px-3 text-[11px] font-medium text-muted-foreground backdrop-blur-sm"
    >
      <span className="font-medium">{t(`workspace.bibliography.group.${group}`)}</span>
      <span className="font-normal tabular-nums">{count}</span>
    </li>
  );
}

interface EntryProps {
  record: BibRecord;
  /** 1-based position among all entries and the total: the DOM only holds a window. */
  ordinal: number;
  total: number;
  /** Times the key is cited in the active document. */
  uses: number;
  placement: Placement;
  measure: Measure;
  /** Roving tabindex: whether this row holds the list's tab stop. */
  tabStop: boolean;
  onFocusRow: (position: number) => void;
  showPath: boolean;
  canCite: boolean;
  /** The two variants offered on hover (`\citep`/`\citet`, or the biblatex pair). */
  variants: readonly CiteCommand[];
  onCite: (command: CiteCommand) => void;
  onOpen: () => void;
  /** "Add to library": sends the entry's BibTeX to the reference library (ADR-0007 §3). */
  onAddToLibrary?: () => void;
  /** The key is also in `pliego.bib` (library conflict): the file that defines it there. */
  conflictWith?: string | null;
}

export function BibliographyEntry({ record, ordinal, total, uses, placement, measure, tabStop, onFocusRow, showPath, canCite, variants, onCite, onOpen, onAddToLibrary, conflictWith }: EntryProps) {
  const { t } = useTranslation();
  const authors = formatAuthors(record.author ? plainText(record.author) : null);
  const tabIndex = tabStop ? 0 : -1;
  const cite = formatCitation('cite', [record.key]);
  const title = record.title ? plainText(record.title) : t('workspace.bibliography.untitled');
  return (
    <li
      ref={measure}
      data-index={placement.index}
      data-kind="entry"
      aria-posinset={ordinal}
      aria-setsize={total}
      style={placementStyle(placement)}
      className="group border-b border-border/70"
    >
      <div className="relative">
        <button
          type="button"
          data-bib-row={ordinal - 1}
          tabIndex={tabIndex}
          onClick={() => onCite('cite')}
          onFocus={() => onFocusRow(ordinal - 1)}
          title={t('workspace.bibliography.insertCommand', { text: cite })}
          className="flex w-full cursor-default gap-2 px-3 py-2 text-left outline-none group-focus-within:bg-muted/70 group-hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <span aria-hidden className="w-6 shrink-0 pt-px text-right text-[11px] text-muted-foreground tabular-nums">
            [{ordinal}]
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] leading-snug text-pretty">
              {authors && <>{authors} </>}
              {record.year && <>({record.year}). </>}
              <i>{title}</i>
              {periodAfter(title)}
              {record.venue && <> {withPeriod(record.venue)}</>}
              <span className="sr-only"> ({record.type})</span>
            </span>
            <span className="mt-1 flex h-6 items-center gap-2">
              <span className="truncate font-mono text-[11px] text-muted-foreground">{record.key}</span>
              {record.live && <span className="shrink-0 text-[11px] text-muted-foreground italic">{t('workspace.bibliography.unsaved')}</span>}
              {conflictWith && (
                <span className="shrink-0 border border-warning/50 px-1 text-[10.5px] text-warning" title={t('workspace.bibliography.library.conflictTitle', { path: conflictWith })}>
                  {t('workspace.bibliography.library.conflict', { path: conflictWith })}
                </span>
              )}
              {showPath && <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground/70">{record.path}</span>}
              <span className={cn(!showPath && 'flex-1')} />
              {uses > 0 && (
                <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                  <span aria-hidden>{uses}×</span>
                  <span className="sr-only">{t('workspace.bibliography.usage', { count: uses })}</span>
                </span>
              )}
            </span>
          </span>
        </button>
        {/* Overlaid on the row's right edge so the hidden actions never take width from the text. */}
        <span className="pointer-events-none absolute right-2 bottom-2 flex gap-px bg-gradient-to-l from-muted from-70% to-transparent pl-4 opacity-0 transition-opacity duration-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          {variants.map((command) => (
            <button
              key={command}
              type="button"
              tabIndex={tabIndex}
              disabled={!canCite}
              aria-label={t('workspace.bibliography.insertCommand', { text: formatCitation(command, [record.key]) })}
              onClick={() => onCite(command)}
              className="h-6 border border-border bg-background px-1.5 font-mono text-[11px] text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50"
            >
              {`\\${command}`}
            </button>
          ))}
          {onAddToLibrary && (
            <button
              type="button"
              tabIndex={tabIndex}
              aria-label={t('workspace.bibliography.addToLibrary')}
              title={t('workspace.bibliography.addToLibrary')}
              onClick={onAddToLibrary}
              className="flex size-6 items-center justify-center border border-border bg-background text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96]"
            >
              <LibraryBigIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={tabIndex}
            aria-label={t('workspace.bibliography.openInEditor')}
            title={t('workspace.bibliography.openInEditor')}
            onClick={onOpen}
            className="flex size-6 items-center justify-center border border-border bg-background text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96]"
          >
            <ExternalLinkIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
          </button>
        </span>
      </div>
    </li>
  );
}
