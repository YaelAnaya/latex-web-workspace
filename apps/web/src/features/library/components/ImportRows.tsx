/**
 * The rows of the import dialog: one per pasted link or BibTeX entry, every one the same 52px box
 * whatever its state (looking up, failed, already in the library, new, in conflict), so nothing
 * moves when a lookup or the preview resolves.
 *
 * One grid for every row: a 16px edge, a 16px mark column, a 12px gap, then text at 44px. The
 * trailing edge is 16px too; ghost icon buttons are pulled out by their own padding so their glyph,
 * not their box, meets that edge.
 */
import { BookmarkIcon, InfoIcon, XIcon } from 'lucide-react';
import { useMemo, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ImportItem, Reference } from '@/lib/api-contract';
import { cn } from '@/lib/utils';
import { morph, vtName } from '@/lib/view-transition';
import { bookmarkletHref } from '../lib/bookmarklet';
import { resolvable, shortAuthors, type DraftRow, type EntryRow, type RowPreview } from '../lib/import-draft';
import { MAX_LINKS } from '../lib/link-resolver';
import { Resolution as ImportReviewResolution } from './ImportReview';
import type { ImportDraft } from './use-import-draft';

export const STROKE = 1.5;

/** Leading edge, mark column and gap: text starts at 44px in every row. */
export const ROW_GRID = 'grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 px-4';

/** Trailing padding of a row inside `RowList`: the scrollbar gutter is taken off it. */
export const IN_LIST = 'pr-[max(0px,calc(1rem-var(--gutter,0px)))]';

/**
 * A list under the field. Its scrollbar gutter is always reserved, so a scrollbar appearing never
 * narrows the rows; the gutter's width (0 with overlay scrollbars) is measured into `--gutter` and
 * taken off the rows' trailing padding, so their last glyph still meets the 16px edge.
 */
export function RowList({ className, style, ...rest }: ComponentProps<'ul'>) {
  return (
    <ul
      ref={(el) => {
        el?.style.setProperty('--gutter', `${el.offsetWidth - el.clientWidth}px`);
      }}
      style={style as CSSProperties}
      className={cn('max-h-[min(48vh,416px)] overflow-y-auto overscroll-contain border-t border-border py-1 [scrollbar-gutter:stable]', className)}
      {...rest}
    />
  );
}

/** A quiet (i) holding complementary copy. 20px glyph box, 40px hit area; `tool` matches 28px icon buttons. */
export function InfoTip({ children, label, side = 'top', className, tool = false }: { children: ReactNode; label: string; side?: 'top' | 'right' | 'bottom' | 'left'; className?: string; tool?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            'relative inline-flex shrink-0 items-center justify-center text-muted-foreground/70 outline-none transition-colors duration-150 ease-out hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50',
            tool ? 'size-7 text-muted-foreground before:absolute before:-inset-1.5' : 'size-5 before:absolute before:-inset-2.5',
            className,
          )}
        >
          <InfoIcon aria-hidden strokeWidth={STROKE} className={tool ? 'size-4' : 'size-3.5'} />
        </button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6} className="max-w-64 leading-snug text-pretty">
        {children}
      </TooltipContent>
    </Tooltip>
  );
}

type Mark = 'new' | 'identical' | 'conflict' | 'failure' | 'checking';

const MARK: Record<Mark, string> = {
  new: 'bg-primary',
  // Hollow: "already there" differs from "new" by shape, not only by color.
  identical: 'border border-muted-foreground/70',
  conflict: 'bg-warning',
  failure: 'bg-error',
  checking: 'animate-pulse bg-muted-foreground/40',
};

/** A 6px square: the status at a glance; the word is for screen readers and tooltips. */
function StatusMark({ mark, label }: { mark: Mark; label?: string }) {
  return (
    <span className="flex size-4 items-center justify-center">
      <span aria-hidden className={cn('inline-block size-1.5 shrink-0', MARK[mark])} />
      {label && <span className="sr-only">{`${label}: `}</span>}
    </span>
  );
}

/** Hover-revealed remove; it always takes its space so trailing columns line up, and shows on focus. */
function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      onClick={onClick}
      className="-mr-1.5 text-muted-foreground opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
    >
      <XIcon strokeWidth={STROKE} />
    </Button>
  );
}

const ROW = cn(ROW_GRID, IN_LIST, 'group h-[52px] text-[13px]');

function Lines({ first, second, dim, firstClass, secondClass }: { first: ReactNode; second: ReactNode; dim?: boolean; firstClass?: string; secondClass?: string }) {
  return (
    <span className="min-w-0">
      {/* Dimmed by color, not opacity: opacity takes the second line below AA contrast. */}
      <span className={cn('block truncate leading-5', dim && 'text-muted-foreground', firstClass)}>{first}</span>
      <span className={cn('block truncate text-[12px] leading-5 text-muted-foreground', secondClass)}>{second}</span>
    </span>
  );
}

const shortLink = (input: string) => input.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** "he2016deep · He, Zhang · 2016" */
function Byline({ citekey, author, year }: { citekey: string; author: string | null | undefined; year: string | null | undefined }) {
  const rest = [shortAuthors(author), year].filter(Boolean).join(' · ');
  return (
    <>
      <span className="font-mono text-[11px]">{citekey}</span>
      {rest && ` · ${rest}`}
    </>
  );
}

/** The draggable "Add to Pliego" bookmark, offered when a site refused a link. */
function BookmarkletChip() {
  const { t } = useTranslation();
  const href = useMemo(() => bookmarkletHref(window.location.origin), []);
  return (
    <span className="inline-flex items-center gap-1.5">
      {/* React refuses `javascript:` in `href`; it is set on the element. Meant to be dragged, not clicked. */}
      <a
        ref={(el) => el?.setAttribute('href', href)}
        draggable
        onClick={(e) => e.preventDefault()}
        className="inline-flex h-7 cursor-grab items-center gap-1.5 border border-border bg-background px-2.5 text-[12px] font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:cursor-grabbing"
      >
        <BookmarkIcon aria-hidden strokeWidth={STROKE} className="size-3.5" />
        {t('views.library.import.link.bookmark.button')}
      </a>
      <InfoTip side="bottom" label={t('views.library.import.row.bookmarkLabel')}>
        {t('views.library.import.row.bookmarkInfo')}
      </InfoTip>
    </span>
  );
}

export function ImportRow({ row, draft, existing }: { row: DraftRow; draft: ImportDraft; /** Library references by id, to name what a conflict would replace. */ existing: Map<string, Reference> }) {
  const style = vtName(`import-row-${row.uid}`, 'import-row');
  if (row.kind === 'pending') return <PendingRow row={row} style={style} onRemove={() => draft.remove(row.uid)} />;
  if (row.kind === 'failure') return <FailureRow row={row} style={style} onRemove={() => draft.remove(row.uid)} />;
  if (row.kind === 'known') return <KnownRow reference={row.reference} input={row.input} style={style} onRemove={() => draft.remove(row.uid)} />;
  return <EntryItemRow row={row} preview={draft.previewOf(row.uid)} checking={draft.checking} draft={draft} existing={existing} style={style} />;
}

function PendingRow({ row, style, onRemove }: { row: Extract<DraftRow, { kind: 'pending' }>; style: CSSProperties; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <li style={style} className={ROW}>
      <StatusMark mark="checking" />
      <span className="min-w-0">
        <span className="block truncate font-mono text-[12px] leading-5 text-muted-foreground">
          <span className="sr-only">{`${t('views.library.import.row.looking')} `}</span>
          {row.input}
        </span>
        <span aria-hidden className="flex h-5 items-center">
          <span className="h-2.5 w-2/5 animate-pulse bg-muted" />
        </span>
      </span>
      <span className="flex items-center justify-end gap-2">
        <RemoveButton label={t('views.library.import.row.stopLooking', { input: shortLink(row.input) })} onClick={onRemove} />
      </span>
    </li>
  );
}

function FailureRow({ row, style, onRemove }: { row: Extract<DraftRow, { kind: 'failure' }>; style: CSSProperties; onRemove: () => void }) {
  const { t } = useTranslation();
  const [helping, setHelping] = useState(false);
  const blocked = row.code === 'blocked-ieee' || row.code === 'blocked-scopus';
  const fix = row.code === 'blocked-ieee' || row.code === 'blocked-scopus' ? 'blocked' : row.code;
  return (
    <li style={style} className={ROW}>
      <StatusMark mark="failure" />
      <Lines
        first={t(`views.library.import.row.failure.${row.code}`)}
        firstClass="text-error"
        second={<span title={row.input || undefined}>{t(`views.library.import.row.fix.${fix}`, { line: row.line ?? '?', count: MAX_LINKS })}</span>}
      />
      <span className="flex items-center justify-end gap-2">
        {blocked &&
          (helping ? (
            <span style={vtName(`import-bm-${row.uid}`, 'import-morph')}>
              <BookmarkletChip />
            </span>
          ) : (
            <Button type="button" size="sm" variant="outline" style={vtName(`import-bm-${row.uid}`, 'import-morph')} onClick={() => morph(() => setHelping(true))}>
              {t('views.library.import.row.useBookmark')}
            </Button>
          ))}
        <RemoveButton label={t('views.library.import.row.remove', { name: row.input ? shortLink(row.input) : t(`views.library.import.row.failure.${row.code}`) })} onClick={onRemove} />
      </span>
    </li>
  );
}

/** An informative message: its icon says the kind, its tooltip says the message. */
function IdenticalTip({ citekey, message }: { citekey: string; message: string }) {
  const { t } = useTranslation();
  return (
    <InfoTip label={t('views.library.import.row.identicalLabel', { key: citekey })} className="text-foreground/70">
      {message}
    </InfoTip>
  );
}

function KnownRow({ reference, input, style, onRemove }: { reference: Reference; input: string; style: CSSProperties; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <li style={style} className={ROW} title={input}>
      <StatusMark mark="identical" label={t('views.library.import.row.status.identical')} />
      <Lines dim first={reference.title ?? reference.citekey} second={<Byline citekey={reference.citekey} author={reference.author} year={reference.year} />} />
      <span className="flex items-center justify-end gap-2">
        <IdenticalTip citekey={reference.citekey} message={t('views.library.import.row.identicalAs', { key: reference.citekey })} />
        <RemoveButton label={t('views.library.import.row.remove', { name: reference.citekey })} onClick={onRemove} />
      </span>
    </li>
  );
}

function entryMark(item: ImportItem | undefined, checking: boolean): Mark {
  if (!item) return checking ? 'checking' : 'failure';
  if (item.status === 'conflict' && !item.existingId) return 'identical';
  return item.status;
}

function EntryItemRow({ row, preview, checking, draft, existing, style }: { row: EntryRow; preview: RowPreview; checking: boolean; draft: ImportDraft; existing: Map<string, Reference>; style: CSSProperties }) {
  const { t } = useTranslation();
  const { item, warning } = preview;
  const mark = entryMark(item, checking);
  const other = item?.existingId ? existing.get(item.existingId) : undefined;
  const conflict = resolvable(item);
  const repeated = item?.status === 'conflict' && !item.existingId;
  const skipped = !item && !checking;
  const title = row.info?.title ?? item?.title ?? row.citekey;

  const second = conflict ? (
    item.reason === 'doi' ? (
      t('views.library.import.row.conflict.doi', { existing: other?.citekey ?? row.citekey })
    ) : (
      t('views.library.import.row.conflict.citekey', { key: row.citekey })
    )
  ) : repeated ? (
    t('views.library.import.row.conflict.repeated')
  ) : skipped ? (
    warning ? t(`views.library.import.warning.${warning.kind}`, { key: warning.key ?? row.citekey, line: warning.line ?? '?' }) : t('views.library.import.row.skipped')
  ) : (
    <Byline citekey={row.citekey} author={row.info?.author} year={row.info?.year} />
  );

  const used = other?.projectCount ?? 0;
  const replaceKey = other?.citekey ?? row.citekey;
  return (
    <li style={style} className={ROW}>
      <StatusMark mark={mark} label={t(`views.library.import.row.status.${skipped ? 'skipped' : !item ? 'checking' : repeated ? 'skipped' : item.status}`)} />
      <Lines dim={mark === 'identical'} first={title} second={second} secondClass={conflict || repeated ? 'text-warning' : skipped ? 'text-error' : undefined} />
      <span className="flex items-center justify-end gap-2">
        {item?.status === 'identical' && <IdenticalTip citekey={row.citekey} message={t('views.library.import.row.identical')} />}
        {conflict && (
          <>
            <InfoTip label={t('views.library.import.row.replaceLabel', { key: row.citekey })}>
              {used > 0 ? t('views.library.import.row.replaceUsed', { key: replaceKey, count: used }) : t('views.library.import.row.replaceUnused', { key: replaceKey })}
            </InfoTip>
            <ImportReviewResolution citekey={row.citekey} value={draft.resolutionOf(row.citekey)} onChange={(v) => draft.resolve(row.citekey, v)} />
          </>
        )}
        <RemoveButton label={t('views.library.import.row.remove', { name: row.citekey || title })} onClick={() => draft.remove(row.uid)} />
      </span>
    </li>
  );
}
