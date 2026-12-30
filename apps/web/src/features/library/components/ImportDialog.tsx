/**
 * Import into the library (ADR-0009, ADR-0010): one field takes links, DOIs, arXiv ids and BibTeX
 * (pasted, typed, dropped or uploaded). Each link becomes a row at once and resolves into its article;
 * each BibTeX entry is a row; the server's preview says what each would do (new, already in the
 * library, in conflict: skip or replace). One all-or-nothing request imports them, and the field then
 * becomes a project search to use them in one or more projects.
 *
 * Changes morph with view transitions (`morph`): rows arrive and leave, the panel grows and shrinks,
 * and the field turns into the search, instead of jumping.
 */
import type { TFunction } from 'i18next';
import { FileUpIcon, LinkIcon, LoaderCircleIcon } from 'lucide-react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { morph, vtName } from '@/lib/view-transition';
import { useLibrary } from '../api';
import { useLibraryErrorMessage } from '../use-library-error';
import './import-dialog.css';
import { ImportProjects, type UsedProject } from './ImportProjects';
import { ImportRow, InfoTip, ROW_GRID, RowList, STROKE } from './ImportRows';
import { useImportDraft, type ImportDraft } from './use-import-draft';

export { IMPORT_MAX_BYTES } from './use-import-draft';

const and = (names: string[], t: TFunction) => (names.length > 1 ? t('views.library.import.announce.list', { items: names.slice(0, -1).join(', '), last: names[names.length - 1] }) : (names[0] ?? ''));

/** What the live region says: the state a sighted user reads off the rows and the footer. */
function announcement(draft: ImportDraft, used: UsedProject[], t: TFunction): string {
  const k = 'views.library.import.announce';
  if (draft.result) {
    const { created, replaced, skipped } = draft.result;
    const main = t(`${k}.imported`, { count: created + replaced });
    const rest = skipped > 0 ? `, ${t('views.library.import.skipped', { count: skipped })}` : '';
    return `${main}${rest}.${used.length > 0 ? ` ${t(`${k}.inUse`, { projects: and(used.map((p) => p.displayName), t) })}` : ''}`;
  }
  if (draft.looking > 0) return t(`${k}.looking`, { count: draft.looking });
  if (draft.rows.length === 0 || draft.checking) return '';
  const parts = [
    draft.toImport > 0 ? t(`${k}.ready`, { count: draft.toImport }) : t(`${k}.nothing`),
    draft.counts.identical > 0 ? t(`${k}.identical`, { count: draft.counts.identical }) : null,
    draft.counts.conflict > 0 ? t(`${k}.conflict`, { count: draft.counts.conflict }) : null,
    draft.counts.failed > 0 ? t(`${k}.failed`, { count: draft.counts.failed }) : null,
  ].filter(Boolean);
  return `${parts.join('; ')}.`;
}

export function ImportDialog({ onClose, initialLink }: { onClose: () => void; /** Looked up on open (the `?add=` deep link). */ initialLink?: string }) {
  const { t } = useTranslation();
  const draft = useImportDraft({ animate: morph, initialLink });
  const [used, setUsed] = useState<UsedProject[]>([]);
  const library = useLibrary().data;
  const existing = useMemo(() => new Map((library ?? []).map((r) => [r.id, r])), [library]);
  const done = draft.phase === 'done' && draft.imported;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            draft.apply();
          }
        }}
        style={vtName('import-panel', 'import-panel')}
        className="top-[14vh] max-h-[calc(100dvh-16vh)] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-[600px]"
      >
        <DialogTitle className="sr-only">{t('views.library.import.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('views.library.import.description')}</DialogDescription>
        {done ? (
          <ImportProjects imported={draft.imported!} used={used} onUsed={setUsed} onDone={onClose} />
        ) : (
          <>
            <Field draft={draft} />
            {draft.rows.length > 0 && (
              <RowList aria-label={t('views.library.import.found')}>
                {draft.rows.map((row) => (
                  <ImportRow key={row.uid} row={row} draft={draft} existing={existing} />
                ))}
              </RowList>
            )}
            {draft.rows.length > 0 && <Footer draft={draft} />}
          </>
        )}
        {/* One polite region, rendered from the start, for every change a screen reader would miss. */}
        <p role="status" className="sr-only">
          {announcement(draft, used, t)}
        </p>
      </DialogContent>
    </Dialog>
  );
}

type Lead = 'link' | 'busy';

/** Two glyphs in one 16px box, crossfaded so the swap never shifts the row. */
function LeadIcon({ state }: { state: Lead }) {
  const glyph = (name: Lead) =>
    cn(
      'absolute inset-0 size-4 text-muted-foreground transition-[opacity,scale,filter] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-opacity',
      state === name ? 'scale-100 opacity-100 blur-0' : 'scale-[0.25] opacity-0 blur-[4px]',
    );
  return (
    <span aria-hidden className="relative size-4">
      <LinkIcon strokeWidth={STROKE} className={glyph('link')} />
      <LoaderCircleIcon strokeWidth={STROKE} className={cn(glyph('busy'), state === 'busy' && 'animate-spin')} />
    </span>
  );
}

/** The one field: a small label above the input (a placeholder is never the label), formats and upload on the trailing edge. */
function Field({ draft }: { draft: ImportDraft }) {
  const { t } = useTranslation();
  const id = useId();
  const [value, setValue] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const take = (text: string) => {
    if (!text.trim()) return;
    draft.addText(text);
    setValue('');
  };
  return (
    <div
      style={vtName('import-field', 'import-morph')}
      className={cn(ROW_GRID, 'h-16')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        const file = e.dataTransfer.files?.[0];
        const text = e.dataTransfer.getData('text');
        if (!file && !text) return;
        e.preventDefault();
        if (file) draft.addFile(file);
        else take(text);
      }}
    >
      <LeadIcon state={draft.looking > 0 ? 'busy' : 'link'} />
      <span className="flex min-w-0 flex-col justify-center gap-0.5">
        <label htmlFor={`${id}-input`} className="text-[12px] leading-4 text-muted-foreground">
          {t('views.library.import.field.label')}
        </label>
        <input
          id={`${id}-input`}
          autoFocus
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={t('views.library.import.field.placeholder')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text');
            if (!pasted.trim()) return;
            e.preventDefault();
            take(pasted);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            take(value);
          }}
          className="h-6 min-w-0 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
        />
      </span>
      <span className="-mr-1.5 flex items-center gap-0.5">
        <InfoTip side="bottom" tool label={t('views.library.import.field.infoLabel')}>
          {t('views.library.import.field.info')}
        </InfoTip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('views.library.import.field.upload')} onClick={() => fileRef.current?.click()} className="text-muted-foreground">
              <FileUpIcon strokeWidth={STROKE} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('views.library.import.field.upload')}
          </TooltipContent>
        </Tooltip>
        <input
          ref={fileRef}
          type="file"
          accept=".bib,.ris,.json,text/x-bibtex,application/x-research-info-systems,application/json,text/plain"
          className="sr-only"
          tabIndex={-1}
          aria-label={t('views.library.import.field.upload')}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) draft.addFile(file);
          }}
        />
      </span>
    </div>
  );
}

/**
 * The footer: the rows already say how each stands, so it speaks only when the button cannot act
 * (nothing new, too large, an error). The primary action's width is reserved for its longest state;
 * the shortcut and the spinner share one slot, so pressing it never resizes it. The shortcut is visual
 * only (aria-hidden); assistive technology gets it from aria-keyshortcuts.
 */
function Footer({ draft }: { draft: ImportDraft }) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const busy = draft.phase === 'applying';
  const error = draft.applyError ?? draft.previewError;
  const message = draft.tooLarge
    ? t('views.library.import.tooLarge')
    : error
      ? errorMessage(error)
      : !draft.checking && draft.looking === 0 && draft.toImport === 0
        ? t('views.library.import.nothing')
        : null;
  const isError = draft.tooLarge || !!error;
  return (
    <div style={vtName('import-footer', 'import-morph')} className={cn(ROW_GRID, 'h-12 border-t border-border bg-muted/50')}>
      <span aria-hidden />
      <p role={isError ? 'alert' : undefined} title={message ?? undefined} className={cn('truncate text-[12px]', isError ? 'text-error' : 'text-muted-foreground')}>
        {message}
      </p>
      <Button
        type="button"
        disabled={!draft.canApply && !busy}
        aria-disabled={busy || undefined}
        aria-keyshortcuts="Meta+Enter"
        onClick={() => draft.apply()}
        style={vtName('import-primary', 'import-morph')}
        className="min-w-32 justify-between"
      >
        {/* The count is in the rows already; the button only names the action. */}
        <span>{t('views.library.import.importButton')}</span>
        <span className="relative flex h-5 w-8 items-center justify-end">
          {busy ? (
            <LoaderCircleIcon aria-label={t('views.library.import.applying')} strokeWidth={STROKE} className="size-3.5 animate-spin" />
          ) : (
            <Kbd aria-hidden className="bg-primary-foreground/15 text-primary-foreground">
              ⌘↵
            </Kbd>
          )}
        </span>
      </Button>
    </div>
  );
}
