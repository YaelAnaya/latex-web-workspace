import { MaximizeIcon, MinusIcon, MoveHorizontalIcon, PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { FIT, stepZoom, ZOOM, type ZoomSetting } from '../lib/layout';
import { PDF_SHORTCUT_LABELS } from '../lib/shortcuts';
import './pdf-zoom.css';

export interface PdfZoomControlsProps {
  scale: number;
  zoom: ZoomSetting;
  onZoom: (zoom: ZoomSetting) => void;
}

/** Square icon button: press feedback on transform only (never `transition-all`). */
const BTN = 'rounded-none transition-transform duration-150 ease-out active:scale-[0.96]';
const ICON = { strokeWidth: 1.5, 'aria-hidden': true } as const;

type Mode = 'width' | 'page' | 'actual';
const CYCLE: { mode: Mode; setting: ZoomSetting; key: 'fitWidth' | 'fullPage' | 'actualSize' }[] = [
  { mode: 'width', setting: FIT.WIDTH, key: 'fitWidth' },
  { mode: 'page', setting: FIT.PAGE, key: 'fullPage' },
  { mode: 'actual', setting: 1, key: 'actualSize' },
];

function modeOf(zoom: ZoomSetting): Mode | null {
  if (zoom === FIT.WIDTH) return 'width';
  if (zoom === FIT.PAGE) return 'page';
  return Math.abs(zoom - 1) < 0.005 ? 'actual' : null;
}

function ModeGlyph({ mode }: { mode: Mode | null }) {
  if (mode === 'page') return <MaximizeIcon {...ICON} className="size-4" />;
  if (mode === 'actual') return <span aria-hidden className="text-[11px] font-medium">1:1</span>;
  // Fit width, and the free zoom (where the next click returns to fit width).
  return <MoveHorizontalIcon {...ICON} className="size-4" />;
}

/**
 * Floating zoom group, bottom-right of the PDF pages (chosen "Expandible"). At rest only the
 * percentage shows, so it covers as little of the page as possible; hover or keyboard focus slides
 * out the view-mode button (one mode at a time: fit width → full page → actual size) and − / +.
 */
export function PdfZoomControls({ scale, zoom, onZoom }: PdfZoomControlsProps) {
  const { t } = useTranslation();
  const percent = Math.round(scale * 100);
  const mode = modeOf(zoom);
  const index = CYCLE.findIndex((c) => c.mode === mode);
  // From a free zoom the cycle restarts at "fit width".
  const next = CYCLE[index < 0 ? 0 : (index + 1) % CYCLE.length]!;
  const current = mode ? t(`workspace.pdf.${CYCLE[index]!.key}`) : t('workspace.pdf.zoomFree');

  return (
    <div role="toolbar" aria-label={t('workspace.pdf.zoom')} className="pdf-zoom absolute right-4 bottom-4 z-20 flex items-center border border-border bg-background p-1 text-[13px] whitespace-nowrap shadow-[0_4px_12px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.06)]">
      <div className="pdf-zoom-reveal grid">
        <div className="flex min-w-0 items-center gap-1 overflow-hidden">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`${t('workspace.pdf.fit')}: ${current}. ${t('workspace.pdf.cycleTo', { mode: t(`workspace.pdf.${next.key}`) })}`}
                onClick={() => onZoom(next.setting)}
                className={cn(
                  'grid size-7 shrink-0 place-items-center outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
                  BTN,
                  mode ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span key={mode ?? 'free'} className="pdf-zoom-swap grid place-items-center">
                  <ModeGlyph mode={mode} />
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent className="flex flex-col items-start gap-0.5">
              <span>{current}</span>
              <span className="opacity-70">{t('workspace.pdf.cycleTo', { mode: t(`workspace.pdf.${next.key}`) })}</span>
            </TooltipContent>
          </Tooltip>
          <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          <IconButton label={t('workspace.pdf.zoomOut')} shortcut={PDF_SHORTCUT_LABELS.zoomOut()} disabled={scale <= ZOOM.MIN + 1e-6} onClick={() => onZoom(stepZoom(scale, -1))} className={cn(BTN, 'size-7 shrink-0')}>
            <MinusIcon {...ICON} />
          </IconButton>
        </div>
      </div>
      <span role="status" aria-label={t('workspace.pdf.zoomReadout', { percent })} className="w-14 shrink-0 text-center text-[12px] tabular-nums">
        {percent} %
      </span>
      <div className="pdf-zoom-reveal grid">
        <div className="flex min-w-0 items-center overflow-hidden">
          <IconButton label={t('workspace.pdf.zoomIn')} shortcut={PDF_SHORTCUT_LABELS.zoomIn()} disabled={scale >= ZOOM.MAX - 1e-6} onClick={() => onZoom(stepZoom(scale, 1))} className={cn(BTN, 'size-7 shrink-0')}>
            <PlusIcon {...ICON} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
