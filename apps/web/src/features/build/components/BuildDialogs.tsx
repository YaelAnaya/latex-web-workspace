import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTexFiles } from '../api';
import { BUILD_DIALOGS, type BuildController } from '../use-build-controller';

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Save-first, trust and root-file dialogs of the manual build flow (APP_FLOW §4). */
export function BuildDialogs({ controller, dirtyPaths }: { controller: BuildController; dirtyPaths: readonly string[] }) {
  const { t } = useTranslation();
  const { dialog, closeDialog, project } = controller;
  const onOpenChange = (open: boolean) => !open && closeDialog();

  return (
    <>
      <AlertDialog open={dialog === BUILD_DIALOGS.SAVE_FIRST} onOpenChange={onOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('build.dialogs.saveFirstTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('build.dialogs.saveFirstDescription', { names: dirtyPaths.map(basename).join(', ') })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <Button variant="outline" onClick={controller.buildSavedOnly}>
              {t('build.dialogs.savedOnly')}
            </Button>
            <AlertDialogAction onClick={() => void controller.saveAllAndBuild()}>{t('build.dialogs.saveAll')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === BUILD_DIALOGS.TRUST} onOpenChange={onOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('build.dialogs.trustTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('build.dialogs.trustDescription', { name: project.displayName })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                // Keep the dialog open until the trust request settles.
                event.preventDefault();
                void controller.trustAndBuild();
              }}
            >
              {t('build.dialogs.trustConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {dialog === BUILD_DIALOGS.ROOT && <RootDialog controller={controller} />}
    </>
  );
}

function RootDialog({ controller }: { controller: BuildController }) {
  const { t } = useTranslation();
  const { project } = controller;
  const files = useTexFiles(project.id);
  const [choice, setChoice] = useState<string | null>(null);
  const options = files.data ?? [];
  const selected = choice ?? (options.includes('main.tex') ? 'main.tex' : (options[0] ?? null));

  return (
    <AlertDialog open onOpenChange={(open) => !open && controller.closeDialog()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('build.dialogs.rootTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('build.dialogs.rootDescription')}</AlertDialogDescription>
        </AlertDialogHeader>
        <Field>
          <FieldLabel htmlFor="build-root-choice">{t('settings.project.root')}</FieldLabel>
          <Select value={selected ?? ''} onValueChange={setChoice} disabled={options.length === 0}>
            <SelectTrigger id="build-root-choice" className="w-full font-mono text-[12px]">
              <SelectValue placeholder={files.isPending ? t('build.toolbar.rootLoading') : t('build.toolbar.rootNone')} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {options.map((path) => (
                  <SelectItem key={path} value={path} className="font-mono text-[12px]">
                    {path}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            disabled={!selected}
            onClick={(event) => {
              event.preventDefault();
              if (selected) void controller.setRootAndBuild(selected);
            }}
          >
            {t('build.dialogs.rootConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
