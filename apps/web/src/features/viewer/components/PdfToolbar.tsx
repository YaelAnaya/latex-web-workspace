import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockAlertIcon,
  CrosshairIcon,
  DownloadIcon,
  LocateFixedIcon,
  PanelLeftIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { cn } from '@/lib/utils';
import { PDF_SHORTCUT_LABELS } from '../lib/shortcuts';

export interface PdfToolbarProps {
  pageIndex: number;
  numPages: number;
  stale: boolean;
  /** A newer PDF is being loaded behind the current one. */
  loading?: boolean;
  downloadUrl: string | undefined;
  searchMiss: boolean;
  searchOpen: boolean;
  thumbnailsOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  onToggleThumbnails: () => void;
  onGoToPage: (pageNumber: number) => void;
  onSearch: (query: string) => void;
  onInverseSync: (() => void) | undefined;
  onForwardSync?: (() => void) | undefined;
  /** Build action shown with the stale badge (UX brief §6: «This PDF does not include recent changes.» Build). */
  onBuild?: (() => void) | undefined;
  /** Status next to the stale badge (deferred build indicator). */
  activity?: React.ReactNode;
}

/** Square icon button: press feedback on transform only (never `transition-all`). */
const BTN = 'rounded-none transition-transform duration-150 ease-out active:scale-[0.96]';
const ICON = { strokeWidth: 1.5, 'aria-hidden': true } as const;

/** Section header of the PDF pane: one 40px row that never wraps. */
export function PdfToolbar(props: PdfToolbarProps) {
  const { t } = useTranslation();
  const { pageIndex, numPages, stale, downloadUrl, searchMiss, searchOpen } = props;
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const hasDoc = numPages > 0;

  const commitPage = () => {
    if (pageDraft !== null) {
      const n = Number.parseInt(pageDraft, 10);
      if (Number.isFinite(n)) props.onGoToPage(n);
    }
    setPageDraft(null);
  };

  const closeSearch = () => {
    setQuery('');
    props.onSearch('');
    props.onSearchOpenChange(false);
  };

  const divider = <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />;

  return (
    <div
      className="flex h-10 shrink-0 items-center gap-1 overflow-hidden border-b border-border bg-surface px-2 text-[13px] whitespace-nowrap"
      role="toolbar"
      aria-label={t('workspace.pdf.title')}
    >
      <IconButton
        label={t('workspace.pdf.thumbnails')}
        aria-pressed={props.thumbnailsOpen}
        onClick={props.onToggleThumbnails}
        className={cn(BTN, 'size-7 shrink-0 aria-pressed:bg-muted aria-pressed:text-foreground')}
      >
        <PanelLeftIcon {...ICON} />
      </IconButton>

      {divider}

      <IconButton
        label={t('workspace.pdf.prevPage')}
        disabled={!hasDoc || pageIndex <= 0}
        onClick={() => props.onGoToPage(pageIndex)}
        className={cn(BTN, 'size-7 shrink-0')}
      >
        <ChevronLeftIcon {...ICON} />
      </IconButton>
      <label className="flex shrink-0 items-center gap-1 tabular-nums">
        <span className="sr-only">{t('workspace.pdf.pageInput')}</span>
        <input
          inputMode="numeric"
          disabled={!hasDoc}
          value={pageDraft ?? (hasDoc ? String(pageIndex + 1) : '–')}
          onChange={(e) => setPageDraft(e.target.value.replace(/\D/g, ''))}
          onBlur={commitPage}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitPage();
            if (e.key === 'Escape') setPageDraft(null);
          }}
          className="h-7 w-9 border border-border bg-background text-center text-[12px] tabular-nums outline-none focus:border-foreground/50 disabled:opacity-50"
        />
        <span className="text-[12px] whitespace-nowrap text-muted-foreground">/ {hasDoc ? numPages : '–'}</span>
      </label>
      <IconButton
        label={t('workspace.pdf.nextPage')}
        disabled={!hasDoc || pageIndex >= numPages - 1}
        onClick={() => props.onGoToPage(pageIndex + 2)}
        className={cn(BTN, 'size-7 shrink-0')}
      >
        <ChevronRightIcon {...ICON} />
      </IconButton>

      <span className="min-w-0 flex-1" />

      {props.activity}
      {stale && (
        <Badge variant="outline" className="shrink-0 gap-1 border-warning text-warning" title={t('workspace.pdf.staleDescription')}>
          <ClockAlertIcon {...ICON} />
          {t('workspace.pdf.stale')}
          <span className="sr-only">: {t('workspace.pdf.staleDescription')}</span>
        </Badge>
      )}
      {stale && props.onBuild && (
        <Button variant="ghost" size="xs" onClick={props.onBuild} className={cn(BTN, 'shrink-0')}>
          {t('build.toolbar.build')}
        </Button>
      )}
      {props.loading && (
        <span role="status" className="flex shrink-0 items-center gap-1 text-[12px] text-muted-foreground">
          <Spinner aria-hidden className="size-3" />
          <span className="sr-only">{t('workspace.pdf.loading')}</span>
        </span>
      )}

      {searchOpen ? (
        <form
          role="search"
          className="flex min-w-0 shrink items-center"
          onSubmit={(e) => {
            e.preventDefault();
            props.onSearch(query);
          }}
        >
          <label className="flex h-7 w-52 min-w-0 shrink items-center gap-1.5 border border-border bg-background px-2 animate-in fade-in-0 slide-in-from-right-1 duration-150 focus-within:border-foreground/50 has-aria-invalid:border-error">
            <SearchIcon {...ICON} className="size-4 shrink-0 text-muted-foreground" />
            <span className="sr-only">{t('workspace.pdf.search')}</span>
            <input
              type="search"
              autoFocus
              disabled={!hasDoc}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  closeSearch();
                }
              }}
              placeholder={t('workspace.pdf.search')}
              aria-invalid={searchMiss || undefined}
              aria-describedby={searchMiss ? 'pdf-search-miss' : undefined}
              className="min-w-0 flex-1 appearance-none bg-transparent text-[12px] outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {searchMiss && (
              <span id="pdf-search-miss" role="status" className="shrink-0 text-[11px] text-error">
                {t('workspace.pdf.noMatches')}
              </span>
            )}
          </label>
          <IconButton label={t('workspace.pdf.searchClose')} type="button" onClick={closeSearch} className={cn(BTN, 'size-7 shrink-0')}>
            <XIcon {...ICON} />
          </IconButton>
        </form>
      ) : (
        <IconButton
          label={t('workspace.pdf.search')}
          shortcut={PDF_SHORTCUT_LABELS.search()}
          disabled={!hasDoc}
          onClick={() => props.onSearchOpenChange(true)}
          className={cn(BTN, 'size-7 shrink-0')}
        >
          <SearchIcon {...ICON} />
        </IconButton>
      )}

      {props.onForwardSync && (
        <IconButton label={t('build.pdf.forwardSync')} shortcut={SHORTCUT_LABELS.forwardSync()} onClick={props.onForwardSync} className={cn(BTN, 'size-7 shrink-0')}>
          <LocateFixedIcon {...ICON} />
        </IconButton>
      )}
      {props.onInverseSync && (
        <IconButton label={t('workspace.pdf.inverseSync')} onClick={props.onInverseSync} className={cn(BTN, 'size-7 shrink-0')}>
          <CrosshairIcon {...ICON} />
        </IconButton>
      )}
      {downloadUrl ? (
        <IconButton label={t('workspace.pdf.download')} asChild className={cn(BTN, 'size-7 shrink-0')}>
          <a href={downloadUrl} download>
            <DownloadIcon {...ICON} />
          </a>
        </IconButton>
      ) : (
        <IconButton label={t('workspace.pdf.download')} disabled className={cn(BTN, 'size-7 shrink-0')}>
          <DownloadIcon {...ICON} />
        </IconButton>
      )}
    </div>
  );
}
