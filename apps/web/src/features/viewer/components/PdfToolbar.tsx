import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockAlertIcon,
  CrosshairIcon,
  DownloadIcon,
  LocateFixedIcon,
  MaximizeIcon,
  MinusIcon,
  MoveHorizontalIcon,
  PanelLeftIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SHORTCUT_LABELS } from '@/features/workspace/shortcuts';
import { cn } from '@/lib/utils';
import { FIT, stepZoom, ZOOM, type ZoomSetting } from '../lib/layout';
import { PDF_SHORTCUT_LABELS } from '../lib/shortcuts';

export interface PdfToolbarProps {
  pageIndex: number;
  numPages: number;
  scale: number;
  zoom: ZoomSetting;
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
  onZoom: (zoom: ZoomSetting) => void;
  onSearch: (query: string) => void;
  onInverseSync: (() => void) | undefined;
  onForwardSync?: (() => void) | undefined;
  /** Build action shown with the stale badge (UX brief §6: «This PDF does not include recent changes.» Build). */
  onBuild?: (() => void) | undefined;
}

/** Square icon button: press feedback on transform only (never `transition-all`). */
const BTN = 'rounded-none transition-transform duration-150 ease-out active:scale-[0.96]';
const ICON = { strokeWidth: 1.5, 'aria-hidden': true } as const;

/** Section header of the PDF pane: one 40px row that never wraps. */
export function PdfToolbar(props: PdfToolbarProps) {
  const { t } = useTranslation();
  const { pageIndex, numPages, scale, zoom, stale, downloadUrl, searchMiss, searchOpen } = props;
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const hasDoc = numPages > 0;
  const percent = Math.round(scale * 100);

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

  const segments: { id: string; label: string; icon: LucideIcon | null; on: boolean; run: () => void }[] = [
    { id: 'width', label: t('workspace.pdf.fitWidth'), icon: MoveHorizontalIcon, on: zoom === FIT.WIDTH, run: () => props.onZoom(FIT.WIDTH) },
    { id: 'page', label: t('workspace.pdf.fullPage'), icon: MaximizeIcon, on: zoom === FIT.PAGE, run: () => props.onZoom(FIT.PAGE) },
    { id: 'actual', label: t('workspace.pdf.actualSize'), icon: null, on: typeof zoom === 'number' && Math.abs(zoom - 1) < 0.005, run: () => props.onZoom(1) },
  ];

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

      {divider}

      <span role="radiogroup" aria-label={t('workspace.pdf.fit')} className="flex shrink-0 border border-border">
        {segments.map((s) => (
          <Tooltip key={s.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="radio"
                aria-checked={s.on}
                aria-label={s.label}
                disabled={!hasDoc}
                onClick={s.run}
                className={cn(
                  'grid h-[26px] w-7 place-items-center text-[11px] text-muted-foreground transition-transform duration-150 ease-out outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50',
                  s.on && 'bg-foreground text-background hover:text-background',
                )}
              >
                {s.icon ? <s.icon {...ICON} className="size-4" /> : <span aria-hidden>1:1</span>}
              </button>
            </TooltipTrigger>
            <TooltipContent>{s.label}</TooltipContent>
          </Tooltip>
        ))}
      </span>
      <IconButton
        label={t('workspace.pdf.zoomOut')}
        shortcut={PDF_SHORTCUT_LABELS.zoomOut()}
        disabled={!hasDoc || scale <= ZOOM.MIN + 1e-6}
        onClick={() => props.onZoom(stepZoom(scale, -1))}
        className={cn(BTN, 'size-7 shrink-0')}
      >
        <MinusIcon {...ICON} />
      </IconButton>
      <span role="status" aria-label={t('workspace.pdf.zoomReadout', { percent })} className="w-11 shrink-0 text-center text-[12px] tabular-nums">
        {percent} %
      </span>
      <IconButton
        label={t('workspace.pdf.zoomIn')}
        shortcut={PDF_SHORTCUT_LABELS.zoomIn()}
        disabled={!hasDoc || scale >= ZOOM.MAX - 1e-6}
        onClick={() => props.onZoom(stepZoom(scale, 1))}
        className={cn(BTN, 'size-7 shrink-0')}
      >
        <PlusIcon {...ICON} />
      </IconButton>

      <span className="min-w-0 flex-1" />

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
