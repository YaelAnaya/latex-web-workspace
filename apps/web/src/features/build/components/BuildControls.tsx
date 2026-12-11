import { PlayIcon, SquareIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SHORTCUT_LABELS } from '@/features/workspace/shortcuts';
import type { BuildController } from '../use-build-controller';

/** Toolbar build segment (UX brief §2): Build, Cancel while running, Auto. */
export function BuildControls({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const { status, starting, canceling, project } = controller;
  const busy = status.busy || starting;
  const autoHint = project.trusted ? t('build.toolbar.autoHint') : t('build.toolbar.autoUntrusted');

  return (
    <div className="flex items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="sm" onClick={controller.requestBuild} aria-disabled={starting || undefined} aria-busy={busy || undefined}>
            {busy ? <Spinner data-icon="inline-start" aria-hidden /> : <PlayIcon data-icon="inline-start" />}
            {busy ? t('build.toolbar.building') : t('build.toolbar.build')}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {t('shortcuts.build')}
          <Kbd>{SHORTCUT_LABELS.build()}</Kbd>
        </TooltipContent>
      </Tooltip>
      {status.canCancel && (
        <IconButton label={t('build.toolbar.cancel')} variant="outline" disabled={canceling} onClick={controller.cancel}>
          <SquareIcon className="fill-current" />
        </IconButton>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <label className="ml-1.5 flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <Switch
              size="sm"
              checked={controller.autoBuild}
              disabled={controller.autoBuildPending}
              onCheckedChange={controller.setAutoBuild}
              aria-describedby="auto-build-hint"
            />
            {t('build.toolbar.auto')}
            <span id="auto-build-hint" className="sr-only">
              {autoHint}
            </span>
          </label>
        </TooltipTrigger>
        <TooltipContent>{autoHint}</TooltipContent>
      </Tooltip>
    </div>
  );
}
