import { ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, ImageIcon, SearchIcon, TableIcon, XIcon } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { foldText, type TocEntry, type TocFloat } from '../lib/document-toc';
import type { OutlineViewState } from '../lib/use-outline-state';

/**
 * Pieces of the outline panel: toolbar, single-line rows (fixed height, ellipsis) with an info
 * tooltip, and the animated fold group.
 */

const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';
const ROW = 'relative flex items-center';
const ACTIVE = 'bg-foreground/[0.06] shadow-[inset_2px_0_0_var(--primary)]';
const HOVER = 'hover:bg-foreground/[0.035]';
const PRESS = 'transition-transform duration-150 ease-out active:scale-[0.96]';

/* ---------- tooltips ---------- */

/** Panel tooltips open to the right (over the editor) so they never cover neighbouring rows. */
function Tip({ content, children, side = 'right' }: { content: ReactNode; children: ReactNode; side?: 'right' | 'bottom' }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {/* No content → nothing renders; the trigger's DOM never changes with it. */}
      {content ? (
        <TooltipContent side={side} sideOffset={8} className="max-w-72 flex-col items-start gap-0.5 text-left text-[12px] leading-4">
          {content}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}

/** Whether the row's `[data-truncate]` text is cut by its ellipsis; measured when the pointer or focus arrives. */
function useTruncation() {
  const [truncated, setTruncated] = useState(false);
  const measure = (event: SyntheticEvent<HTMLElement>) => {
    const el = event.currentTarget.querySelector<HTMLElement>('[data-truncate]');
    if (el) setTruncated(el.scrollWidth > el.clientWidth + 1);
  };
  return [truncated, measure] as const;
}

/** Marks the search match inside `text`. */
export function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? foldText(text).indexOf(foldText(query)) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-primary/15 text-foreground">{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

/* ---------- toolbar ---------- */

export function OutlineToolbar({ s }: { s: OutlineViewState }) {
  const { t } = useTranslation();
  const foldLabel = s.allCollapsed ? t('docs.outline.unfoldAll') : t('docs.outline.foldAll');
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 pt-3 pb-2">
      <label className="flex h-8 items-center gap-2 border border-input bg-background pr-1 pl-2.5 focus-within:border-ring">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        <input
          value={s.query}
          onChange={(e) => s.setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && s.setQuery('')}
          placeholder={t('docs.outline.search')}
          aria-label={t('docs.outline.searchLabel')}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        />
        {/* Slot always reserved: the clear button never resizes the field. */}
        <Tip content={s.q ? t('docs.outline.clearSearchHint') : null} side="bottom">
          <button
            type="button"
            aria-label={t('docs.outline.clearSearch')}
            tabIndex={s.q ? 0 : -1}
            aria-hidden={!s.q}
            onClick={() => s.setQuery('')}
            className={cn('grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground', PRESS, FOCUS, !s.q && 'invisible')}
          >
            <XIcon className="size-3.5" />
          </button>
        </Tip>
      </label>
      <div className="flex h-7 items-center gap-2">
        <button
          type="button"
          role="switch"
          aria-checked={s.showFloats}
          onClick={() => s.setShowFloats(!s.showFloats)}
          className={cn('-ml-1 flex h-7 items-center gap-2 px-1 text-[12.5px] text-muted-foreground hover:text-foreground', FOCUS)}
        >
          <span className={cn('relative h-4 w-7 shrink-0 transition-colors duration-150', s.showFloats ? 'bg-primary' : 'bg-foreground/15')}>
            <span
              className={cn(
                'absolute top-0.5 left-0.5 size-3 bg-background shadow-[0_1px_2px_rgb(0_0_0/0.2)] transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]',
                s.showFloats && 'translate-x-3',
              )}
            />
          </span>
          {t('docs.outline.floats')}
        </button>
        <Tip content={s.searching ? null : foldLabel} side="bottom">
          <button
            type="button"
            onClick={() => s.setAllCollapsed(!s.allCollapsed)}
            disabled={s.searching}
            aria-label={foldLabel}
            className={cn('ml-auto grid size-7 shrink-0 place-items-center text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-40', PRESS, FOCUS)}
          >
            {s.allCollapsed ? <ChevronsUpDownIcon className="size-4" strokeWidth={1.75} /> : <ChevronsDownUpIcon className="size-4" strokeWidth={1.75} />}
          </button>
        </Tip>
      </div>
    </div>
  );
}

/* ---------- fold group ---------- */

/** Animates height (to/from auto) and opacity; closed content stays mounted but inert. */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="outline-collapse" data-open={open ? '' : undefined} inert={!open}>
      {children}
    </div>
  );
}

/* ---------- rows ---------- */

function Chevron({ open, title, onToggle }: { open: boolean; title: string; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <Tip content={open ? t('docs.outline.fold') : t('docs.outline.unfold')}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        aria-label={open ? t('docs.outline.foldSection', { title }) : t('docs.outline.unfoldSection', { title })}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        className={cn('grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground', PRESS)}
      >
        <ChevronRightIcon className={cn('size-3.5 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]', open && 'rotate-90')} strokeWidth={1.75} />
      </button>
    </Tip>
  );
}

export interface HeadingRowProps {
  entry: TocEntry;
  s: OutlineViewState;
  numberCh: number;
  indent: number;
  /** Tooltip's second line: what the section holds. */
  info: string;
  onReveal: (line: number) => void;
}

export function HeadingRow({ entry: e, s, numberCh, indent, info, onReveal }: HeadingRowProps) {
  const active = s.activeEntry?.index === e.index;
  const foldable = s.canFold(e) && !s.searching;
  const open = !s.isCollapsed(e);
  const onTrail = s.trail.has(e.index);
  const [truncated, measure] = useTruncation();
  const tip =
    truncated || info ? (
      <>
        <span className="font-medium">{e.number ? `${e.number} ${e.title}` : e.title}</span>
        {info ? <span className="opacity-70">{info}</span> : null}
      </>
    ) : null;

  return (
    <div className={cn(ROW, 'h-8', active ? ACTIVE : HOVER)} style={{ paddingLeft: indent }}>
      <span className="flex w-6 shrink-0 justify-center">{foldable && <Chevron open={open} title={e.title} onToggle={() => s.toggle(e.index)} />}</span>
      <Tip content={tip}>
        <button
          type="button"
          data-outline-row
          tabIndex={-1}
          aria-current={active ? 'location' : undefined}
          onPointerEnter={measure}
          onFocus={measure}
          onClick={() => onReveal(e.line)}
          onKeyDown={(ev) => {
            if (!foldable) return;
            if ((ev.key === 'ArrowRight' && !open) || (ev.key === 'ArrowLeft' && open)) {
              ev.preventDefault();
              s.toggle(e.index);
            }
          }}
          className={cn('flex h-full min-w-0 flex-1 items-center gap-2 pr-3 pl-1 text-left', FOCUS)}
        >
          <span className={cn('shrink-0 text-[12.5px] tabular-nums', onTrail ? 'text-foreground' : 'text-muted-foreground')} style={{ width: `${numberCh}ch` }}>
            {e.number}
          </span>
          <span
            data-truncate
            className={cn('min-w-0 truncate text-[13px]', e.depth === 0 ? 'font-medium text-foreground' : onTrail ? 'text-foreground' : 'text-foreground/80', e.number === null && 'italic')}
          >
            <Highlight text={e.title} query={s.q} />
          </span>
        </button>
      </Tip>
    </div>
  );
}

export function FloatRow({ f, s, indent, label, onReveal }: { f: TocFloat; s: OutlineViewState; indent: number; label: string; onReveal: (line: number) => void }) {
  const active = s.activeFloat === f;
  const [truncated, measure] = useTruncation();
  const Icon = f.kind === 'figure' ? ImageIcon : TableIcon;
  const tip = truncated ? (
    <>
      <span className="font-medium">{label}</span>
      <span className="opacity-70">{f.caption}</span>
    </>
  ) : null;
  return (
    <div className={cn(ROW, 'h-7', active ? ACTIVE : HOVER)} style={{ paddingLeft: indent }}>
      <span className={cn('flex w-6 shrink-0 justify-center', active ? 'text-primary' : 'text-muted-foreground')}>
        <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
      </span>
      <Tip content={tip}>
        <button
          type="button"
          data-outline-row
          tabIndex={-1}
          aria-current={active ? 'location' : undefined}
          onPointerEnter={measure}
          onFocus={measure}
          onClick={() => onReveal(f.line)}
          className={cn('flex h-full min-w-0 flex-1 items-center pr-3 pl-1 text-left text-[12px]', FOCUS, active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}
        >
          <span data-truncate className="min-w-0 truncate">
            <span className={cn('tabular-nums', active ? 'font-medium' : 'text-foreground/80')}>
              <Highlight text={label} query={s.q} />
            </span>
            <span aria-hidden> · </span>
            <Highlight text={f.caption} query={s.q} />
          </span>
        </button>
      </Tip>
    </div>
  );
}
