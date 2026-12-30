import { Link } from '@tanstack/react-router';
import { ArrowUpRightIcon, CircleAlertIcon, CircleCheckIcon, ClockAlertIcon, DownloadIcon, EllipsisIcon, KeyboardIcon, LoaderIcon, PlayIcon, SettingsIcon, SlidersHorizontalIcon, SquareIcon, TriangleAlertIcon, type LucideIcon } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
import { Kbd } from '@/components/ui/kbd';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useUpdateProjectSettings } from '@/features/projects/api';
import { artifactPdfUrl } from '@/features/viewer/api';
import { PdfFirstPage } from '@/features/viewer/components/PdfFirstPage';
import { useFirstPage } from '@/features/viewer/use-first-page';
import { ShortcutsDialog } from '@/features/editor-shell/components/ShortcutsDialog';
import { SHORTCUT_LABELS } from '@/features/editor-shell/shortcuts';
import { ENGINES, type Engine } from '@/lib/api-contract';
import { formatRelativeTime } from '@/lib/format';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { useTexFiles } from '../api';
import { PDF_FRESHNESS } from '../lib/build-state';
import type { BuildController } from '../use-build-controller';
import { compileState, useBuildWarnings, type CompileState } from '../use-compile-state';

const STATUS_ICON: Record<CompileState, { icon: LucideIcon; className: string }> = {
  ok: { icon: CircleCheckIcon, className: 'text-success' },
  warn: { icon: TriangleAlertIcon, className: 'text-warning' },
  stale: { icon: ClockAlertIcon, className: 'text-warning' },
  busy: { icon: LoaderIcon, className: 'text-muted-foreground animate-spin motion-reduce:animate-none' },
  error: { icon: CircleAlertIcon, className: 'text-error' },
};

const TRIGGER =
  'grid size-8 shrink-0 place-items-center text-muted-foreground outline-none transition-transform duration-150 ease-out hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.96] data-[state=open]:bg-muted data-[state=open]:text-foreground';
const ROW = 'flex h-9 w-full items-center gap-2.5 px-3 text-left text-[13px] outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50';
const VALUE_TRIGGER =
  'h-7 w-auto gap-1 border-0 bg-transparent px-1.5 text-[13px] text-muted-foreground shadow-none hover:bg-muted hover:text-foreground data-[state=open]:bg-muted dark:bg-transparent';

function ActionRow({ icon: Icon, children, kbd, onClick, disabled }: { icon: LucideIcon; children: ReactNode; kbd?: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={ROW}>
      <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex-1">{children}</span>
      {kbd && <Kbd>{kbd}</Kbd>}
    </button>
  );
}

function RowContent({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <>
      <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex-1">{children}</span>
    </>
  );
}

function EngineField({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const { project } = controller;
  const update = useUpdateProjectSettings(project.id);
  const current: Engine = update.isPending ? (update.variables?.engine ?? project.settings.engine) : project.settings.engine;
  return (
    <Select
      value={current}
      onValueChange={(value) => {
        const engine = value as Engine;
        if (engine === current) return;
        update.mutate(
          { engine },
          {
            onSuccess: () => toast({ key: 'compile-settings', tone: 'info', title: t('build.toasts.engineChanged', { engine: t(`editor.status.engine.${engine}`) }), description: t('build.toasts.nextBuild') }),
            onError: (error) => toast({ key: 'compile-settings', tone: 'error', title: errorMessage(error) }),
          },
        );
      }}
    >
      <SelectTrigger size="sm" aria-label={t('editor.toolbar.engine')} className={VALUE_TRIGGER}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {Object.values(ENGINES).map((engine) => (
          <SelectItem key={engine} value={engine} className="text-[13px]">
            {t(`editor.status.engine.${engine}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RootField({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const { project } = controller;
  const files = useTexFiles(project.id);
  const update = useUpdateProjectSettings(project.id);
  const current = update.isPending ? (update.variables?.rootTex ?? project.settings.rootTex) : project.settings.rootTex;
  const options = files.data ?? [];
  // Keep the configured root selectable even when the scan does not reach it.
  const items = current && !options.includes(current) ? [current, ...options] : options;
  const placeholder = files.isPending ? t('build.toolbar.rootLoading') : files.isError ? errorMessage(files.error) : items.length === 0 ? t('build.toolbar.rootNone') : t('build.settings.rootPlaceholder');
  return (
    <Select
      value={current ?? undefined}
      disabled={items.length === 0}
      onValueChange={(rootTex) => {
        if (rootTex === project.settings.rootTex) return;
        update.mutate(
          { rootTex },
          {
            onSuccess: () => toast({ key: 'compile-settings', tone: 'info', title: t('build.toasts.rootChanged', { path: rootTex }), description: t('build.toasts.nextBuild') }),
            onError: (error) => toast({ key: 'compile-settings', tone: 'error', title: errorMessage(error) }),
          },
        );
      }}
    >
      <SelectTrigger size="sm" aria-label={t('editor.toolbar.rootFile')} className={cn(VALUE_TRIGGER, 'max-w-44 font-mono text-[12px]')}>
        <SelectValue placeholder={<span className="font-sans">{placeholder}</span>} />
      </SelectTrigger>
      <SelectContent position="popper" align="end" className="max-h-72">
        {items.map((path) => (
          <SelectItem key={path} value={path} className="font-mono text-[12px]">
            {path}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function AutoSaveField({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const id = useId();
  const { project } = controller;
  const update = useUpdateProjectSettings(project.id);
  const on = update.isPending ? (update.variables?.autoSave ?? project.settings.autoSave) : project.settings.autoSave;
  return (
    <div className="flex h-9 items-center gap-2.5 px-3 text-[13px]">
      <label htmlFor={id} className="flex-1">
        {t('build.settings.autoSave')}
      </label>
      <Switch
        id={id}
        checked={on}
        disabled={update.isPending}
        onCheckedChange={(autoSave) => update.mutate({ autoSave }, { onError: (error) => toast({ key: 'compile-settings', tone: 'error', title: errorMessage(error) }) })}
      />
    </div>
  );
}

/** Destacado hero: first page of the PDF, the build state in words, when and how long; ↗ opens the log. */
function Hero({ controller, onOpenLog }: { controller: BuildController; onOpenLog: () => void }) {
  const { t, i18n } = useTranslation();
  const warnings = useBuildWarnings(controller.project.id);
  const state = compileState(controller.status, controller.starting, warnings);
  const { icon: Icon, className } = STATUS_ICON[state];
  const latest = controller.latest;
  const page = useFirstPage(controller.project.id, latest?.artifact.id);
  const { phase, freshness } = controller.status;
  const finished = latest?.build.finishedAt;
  const started = latest?.build.startedAt;
  const seconds = finished && started ? (Date.parse(finished) - Date.parse(started)) / 1000 : null;
  const pdf = freshness === PDF_FRESHNESS.NONE ? t('command.statusNone') : freshness === PDF_FRESHNESS.STALE ? t('build.status.pdfStale') : t('build.status.pdfFresh');
  return (
    <div className="m-2 flex gap-3 border border-border bg-surface p-3">
      <PdfFirstPage page={page} alt={t('build.panel.preview')} className="h-auto w-16 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[14px] font-medium">
            <Icon aria-hidden strokeWidth={1.5} className={cn('size-4 shrink-0', className)} />
            <span aria-live="polite">{t(`build.phase.${phase}`)}</span>
          </p>
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={t('build.status.open')} onClick={onOpenLog} className="-mt-1 -mr-1 grid size-7 shrink-0 place-items-center text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
                <ArrowUpRightIcon aria-hidden strokeWidth={1.5} className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t('build.status.open')}</TooltipContent>
          </Tooltip>
        </div>
        <p className="text-[13px] text-pretty text-muted-foreground">
          {pdf}
          {page && ` · ${t('build.panel.pages', { count: page.pages })}`}
          {warnings > 0 && ` · ${t('build.toasts.builtWithWarnings', { count: warnings }).toLowerCase()}`}
        </p>
        {finished && (
          <p className="mt-2 text-[12px] text-muted-foreground tabular-nums">
            {formatRelativeTime(finished, i18n.language)}
            {seconds !== null && seconds >= 0 && ` · ${seconds.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The top bar's ⋯ (chosen "Destacado"): a panel, not a menu, because it holds form controls. It
 * leads with the PDF's first page and the build state, then engine and root file (value on the
 * right), build actions and settings, and ends with a link to the full build log.
 */
export function CompileOptionsPanel({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const { project, status } = controller;
  const busy = status.busy || controller.starting;
  const [open, setOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const artifact = controller.latest?.artifact ?? null;
  const showLog = () => useLayoutStore.getState().showPanelTab(PANEL_TABS.BUILD_LOG);
  const download = () => {
    if (!artifact) return;
    const link = document.createElement('a');
    link.href = artifactPdfUrl(project.id, artifact.id, true);
    link.download = '';
    link.click();
  };

  return (
    <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger aria-label={t('editor.toolbar.more')} className={TRIGGER}>
            <EllipsisIcon aria-hidden strokeWidth={1.5} className="size-4" />
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('editor.toolbar.more')}</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          aria-label={t('editor.toolbar.more')}
          // Focus the panel itself, not its first button: that would pop the ↗ tooltip on every open.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          tabIndex={-1}
          className="z-50 w-80 origin-(--radix-popover-content-transform-origin) border border-border bg-popover text-popover-foreground shadow-[0_12px_32px_-12px_rgb(0_0_0/0.25),0_1px_2px_rgb(0_0_0/0.06)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] data-[state=open]:duration-150"
        >
          <Hero controller={controller} onOpenLog={showLog} />
          <div className="px-1 pb-1">
            <div className="flex h-9 items-center gap-2.5 pr-1.5 pl-3 text-[13px]">
              <span className="flex-1">{t('editor.toolbar.engine')}</span>
              <EngineField controller={controller} />
            </div>
            <div className="flex h-9 items-center gap-2.5 pr-1.5 pl-3 text-[13px]">
              <span className="flex-1">{t('editor.toolbar.rootFile')}</span>
              <RootField controller={controller} />
            </div>
            <AutoSaveField controller={controller} />
          </div>
          <div className="border-t border-border p-1">
            {busy ? (
              <ActionRow icon={SquareIcon} onClick={controller.cancel} disabled={!status.canCancel || controller.canceling}>
                {t('build.toolbar.cancel')}
              </ActionRow>
            ) : (
              <ActionRow icon={PlayIcon} kbd={SHORTCUT_LABELS.build()} onClick={controller.requestBuild}>
                {t('build.toolbar.build')}
              </ActionRow>
            )}
            <ActionRow icon={DownloadIcon} onClick={download} disabled={!artifact}>
              {t('editor.pdf.download')}
            </ActionRow>
            <ActionRow
              icon={KeyboardIcon}
              onClick={() => {
                setOpen(false);
                setShortcutsOpen(true);
              }}
            >
              {t('shortcuts.title')}
            </ActionRow>
            <Link to="/projects/$projectId/settings" params={{ projectId: project.id }} className={ROW}>
              <RowContent icon={SlidersHorizontalIcon}>{t('editor.toolbar.settings')}</RowContent>
            </Link>
            <Link to="/config" className={ROW}>
              <RowContent icon={SettingsIcon}>{t('editor.toolbar.appSettings')}</RowContent>
            </Link>
          </div>
          <button type="button" onClick={showLog} className={cn(ROW, 'h-10 border-t border-border font-medium')}>
            <ArrowUpRightIcon aria-hidden strokeWidth={1.5} className="size-4 shrink-0" />
            <span className="flex-1">{t('build.panel.fullLog')}</span>
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </>
  );
}
