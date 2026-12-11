import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockAlertIcon,
  CrosshairIcon,
  DownloadIcon,
  LocateFixedIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SHORTCUT_LABELS } from '@/features/workspace/shortcuts';
import { FIT, stepZoom, ZOOM_PRESETS, type ZoomSetting } from '../lib/layout';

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
  onGoToPage: (pageNumber: number) => void;
  onZoom: (zoom: ZoomSetting) => void;
  onSearch: (query: string) => void;
  onInverseSync: (() => void) | undefined;
  onForwardSync?: (() => void) | undefined;
  /** Build action shown with the stale badge (UX brief §6: «This PDF does not include recent changes.» Build). */
  onBuild?: (() => void) | undefined;
}

export function PdfToolbar(props: PdfToolbarProps) {
  const { t } = useTranslation();
  const { pageIndex, numPages, scale, stale, downloadUrl, searchMiss } = props;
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

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 overflow-hidden border-b border-border bg-surface px-2 text-[13px] whitespace-nowrap" role="toolbar" aria-label={t('workspace.pdf.title')}>
      {stale && (
        <Badge variant="outline" className="gap-1 border-warning text-warning" title={t('workspace.pdf.staleDescription')}>
          <ClockAlertIcon aria-hidden />
          {t('workspace.pdf.stale')}
          <span className="sr-only">: {t('workspace.pdf.staleDescription')}</span>
        </Badge>
      )}
      {stale && props.onBuild && (
        <Button variant="ghost" size="xs" onClick={props.onBuild}>
          {t('build.toolbar.build')}
        </Button>
      )}
      {props.loading && (
        <span role="status" className="flex items-center gap-1 text-[12px] text-muted-foreground">
          <Spinner aria-hidden className="size-3" />
          <span className="sr-only">{t('workspace.pdf.loading')}</span>
        </span>
      )}
      <div className="ml-auto flex min-w-0 items-center gap-0.5">
        <IconButton label={t('workspace.pdf.prevPage')} disabled={!hasDoc || pageIndex <= 0} onClick={() => props.onGoToPage(pageIndex)}>
          <ChevronLeftIcon />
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
            className="h-7 w-10 rounded-sm border border-input bg-background text-center"
          />
          <span className="text-muted-foreground">/ {hasDoc ? numPages : '–'}</span>
        </label>
        <IconButton label={t('workspace.pdf.nextPage')} disabled={!hasDoc || pageIndex >= numPages - 1} onClick={() => props.onGoToPage(pageIndex + 2)}>
          <ChevronRightIcon />
        </IconButton>

        <span aria-hidden className="mx-1 h-4 w-px bg-border" />

        <IconButton label={t('workspace.pdf.zoomOut')} disabled={!hasDoc || scale <= 0.5} onClick={() => props.onZoom(stepZoom(scale, -1))}>
          <MinusIcon />
        </IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" disabled={!hasDoc} className="w-[4.75rem] tabular-nums" aria-label={`${t('workspace.pdf.zoom')}: ${percent}%`}>
              {percent}%
              <ChevronDownIcon data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => props.onZoom(FIT.WIDTH)}>{t('workspace.pdf.fitWidth')}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => props.onZoom(FIT.PAGE)}>{t('workspace.pdf.fitPage')}</DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {ZOOM_PRESETS.map((z) => (
                <DropdownMenuItem key={z} onSelect={() => props.onZoom(z)} className="tabular-nums">
                  {Math.round(z * 100)}%
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton label={t('workspace.pdf.zoomIn')} disabled={!hasDoc || scale >= 4} onClick={() => props.onZoom(stepZoom(scale, 1))}>
          <PlusIcon />
        </IconButton>

        <span aria-hidden className="mx-1 h-4 w-px bg-border" />

        <form
          role="search"
          className="flex min-w-0 shrink items-center"
          onSubmit={(e) => {
            e.preventDefault();
            props.onSearch(query);
          }}
        >
          <label className="relative flex min-w-0 items-center">
            <span className="sr-only">{t('workspace.pdf.search')}</span>
            <SearchIcon aria-hidden className="pointer-events-none absolute left-1.5 size-3.5 text-muted-foreground" />
            <input
              type="search"
              disabled={!hasDoc}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('workspace.pdf.search')}
              aria-invalid={searchMiss || undefined}
              aria-describedby={searchMiss ? 'pdf-search-miss' : undefined}
              className="h-7 w-24 min-w-0 rounded-sm border border-input bg-background pr-1 pl-6 text-[12px] transition-[width] duration-150 focus:w-40 aria-invalid:border-error"
            />
          </label>
          {searchMiss && (
            <span id="pdf-search-miss" role="status" className="ml-1 text-[12px] text-error">
              {t('workspace.pdf.noMatches')}
            </span>
          )}
        </form>

        {props.onForwardSync && (
          <IconButton label={t('build.pdf.forwardSync')} shortcut={SHORTCUT_LABELS.forwardSync()} onClick={props.onForwardSync}>
            <LocateFixedIcon />
          </IconButton>
        )}
        {props.onInverseSync && (
          <IconButton label={t('workspace.pdf.inverseSync')} onClick={props.onInverseSync}>
            <CrosshairIcon />
          </IconButton>
        )}
        {downloadUrl ? (
          <IconButton label={t('workspace.pdf.download')} asChild>
            <a href={downloadUrl} download>
              <DownloadIcon />
            </a>
          </IconButton>
        ) : (
          <IconButton label={t('workspace.pdf.download')} disabled>
            <DownloadIcon />
          </IconButton>
        )}
      </div>
    </div>
  );
}
