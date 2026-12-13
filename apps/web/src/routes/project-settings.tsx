import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { ShieldAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import { CogIcon } from 'lucide-react';
import { ViewHeader } from '@/features/shell/ViewHeader';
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
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useTexFiles } from '@/features/build/api';
import { projectQueryOptions, useSetTrust, useUpdateProjectSettings } from '@/features/projects/api';
import { parseBounded, SETTINGS_LIMITS, settingsPatch, toDraft, type SettingsDraft as Draft } from '@/features/build/lib/settings-form';
import { ENGINES, type Engine, type Project } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';

const route = getRouteApi('/app/shell/projects/$projectId/settings');

/** Root, engine, auto build/save, debounce, timeout and trust (FR-06, UX brief §2 Settings). */
export function ProjectSettingsPage() {
  const { t } = useTranslation();
  const { projectId } = route.useParams();
  const { data: project } = useSuspenseQuery(projectQueryOptions(projectId));

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <ViewHeader
        icon={CogIcon}
        parents={[
          <Link key="projects" to="/projects" className="hover:text-foreground hover:underline">
            {t('views.projects.title')}
          </Link>,
          <Link key="project" to="/projects/$projectId" params={{ projectId }} className="hover:text-foreground hover:underline">
            {project.displayName}
          </Link>,
        ]}
        title={t('settings.projectTitle')}
      />
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-2xl min-h-0 flex-1 flex-col gap-8 overflow-y-auto px-6 py-8">
        {/* Keyed: a saved (or externally changed) settings object resets the draft. */}
        <BuildSettingsForm key={JSON.stringify(project.settings)} project={project} />
        <TrustSection project={project} />
      </main>
    </div>
  );
}

function BuildSettingsForm({ project }: { project: Project }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const ids = useId();
  const saved = project.settings;
  const [draft, setDraft] = useState<Draft>(() => toDraft(saved));
  const [status, setStatus] = useState<string | null>(null);
  const files = useTexFiles(project.id);
  const update = useUpdateProjectSettings(project.id);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setStatus(null);
    setDraft((d) => ({ ...d, [key]: value }));
  };

  const debounceInvalid = parseBounded(draft.debounceMs, SETTINGS_LIMITS.debounceMs) === null;
  const timeoutInvalid = parseBounded(draft.timeoutSeconds, SETTINGS_LIMITS.timeoutSeconds) === null;
  const patch = settingsPatch(saved, draft);
  const dirty = patch !== null && Object.keys(patch).length > 0;
  const rootOptions = files.data ?? [];
  const rootMissing = !!draft.rootTex && files.isSuccess && !rootOptions.includes(draft.rootTex);

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!patch || !dirty) return;
    update.mutate(patch, {
      onSuccess: () => setStatus(t('build.settings.saved')),
      onError: (error) => setStatus(errorMessage(error)),
    });
  };

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <FieldSet disabled={update.isPending}>
        <FieldLegend>{t('settings.sections.build')}</FieldLegend>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${ids}-root`}>{t('settings.project.root')}</FieldLabel>
            <Select value={draft.rootTex ?? ''} onValueChange={(v) => set('rootTex', v)}>
              <SelectTrigger id={`${ids}-root`} className="w-full font-mono text-[12px]" aria-describedby={`${ids}-root-help`}>
                <SelectValue placeholder={files.isPending ? t('build.toolbar.rootLoading') : t('build.settings.rootPlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {rootMissing && draft.rootTex && (
                    <SelectItem value={draft.rootTex} className="font-mono text-[12px]">
                      {t('build.settings.rootMissing', { path: draft.rootTex })}
                    </SelectItem>
                  )}
                  {rootOptions.map((path) => (
                    <SelectItem key={path} value={path} className="font-mono text-[12px]">
                      {path}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription id={`${ids}-root-help`}>
              {files.isError ? errorMessage(files.error) : files.isSuccess && rootOptions.length === 0 ? t('build.toolbar.rootNone') : t('build.settings.rootHelp')}
            </FieldDescription>
          </Field>

          <Field orientation="horizontal">
            <FieldLabel htmlFor={`${ids}-engine`} className="flex-1">
              {t('settings.project.engine')}
            </FieldLabel>
            <Select value={draft.engine} onValueChange={(v) => set('engine', v as Engine)}>
              <SelectTrigger id={`${ids}-engine`} className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {Object.values(ENGINES).map((engine) => (
                    <SelectItem key={engine} value={engine}>
                      {t(`workspace.status.engine.${engine}`)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>

          <Field orientation="horizontal">
            <Switch id={`${ids}-auto`} checked={draft.autoBuild} onCheckedChange={(v) => set('autoBuild', v)} />
            <FieldContent>
              <FieldLabel htmlFor={`${ids}-auto`}>{t('settings.project.autoBuild')}</FieldLabel>
              <FieldDescription>{project.trusted ? t('build.settings.autoBuildHelp') : t('build.toolbar.autoUntrusted')}</FieldDescription>
            </FieldContent>
          </Field>

          <Field orientation="horizontal">
            <Switch id={`${ids}-autosave`} checked={draft.autoSave} onCheckedChange={(v) => set('autoSave', v)} />
            <FieldContent>
              <FieldLabel htmlFor={`${ids}-autosave`}>{t('build.settings.autoSave')}</FieldLabel>
              <FieldDescription>{t('build.settings.autoSaveHelp')}</FieldDescription>
            </FieldContent>
          </Field>

          <Field data-invalid={debounceInvalid || undefined}>
            <FieldLabel htmlFor={`${ids}-debounce`}>{t('build.settings.debounce')}</FieldLabel>
            <Input
              id={`${ids}-debounce`}
              inputMode="numeric"
              value={draft.debounceMs}
              onChange={(e) => set('debounceMs', e.target.value)}
              aria-invalid={debounceInvalid || undefined}
              aria-describedby={`${ids}-debounce-help`}
              className="w-32 tabular-nums"
            />
            {debounceInvalid ? (
              <FieldError id={`${ids}-debounce-help`}>{t('build.settings.invalidRange', SETTINGS_LIMITS.debounceMs)}</FieldError>
            ) : (
              <FieldDescription id={`${ids}-debounce-help`}>{t('build.settings.debounceHelp')}</FieldDescription>
            )}
          </Field>

          <Field data-invalid={timeoutInvalid || undefined}>
            <FieldLabel htmlFor={`${ids}-timeout`}>{t('build.settings.timeout')}</FieldLabel>
            <Input
              id={`${ids}-timeout`}
              inputMode="numeric"
              value={draft.timeoutSeconds}
              onChange={(e) => set('timeoutSeconds', e.target.value)}
              aria-invalid={timeoutInvalid || undefined}
              aria-describedby={`${ids}-timeout-help`}
              className="w-32 tabular-nums"
            />
            {timeoutInvalid ? (
              <FieldError id={`${ids}-timeout-help`}>{t('build.settings.invalidRange', SETTINGS_LIMITS.timeoutSeconds)}</FieldError>
            ) : (
              <FieldDescription id={`${ids}-timeout-help`}>{t('build.settings.timeoutHelp')}</FieldDescription>
            )}
          </Field>
        </FieldGroup>
      </FieldSet>
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={!dirty || update.isPending}>
          {t('build.settings.save')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={!dirty && !debounceInvalid && !timeoutInvalid}
          onClick={() => {
            setDraft(toDraft(saved));
            setStatus(null);
          }}
        >
          {t('build.settings.reset')}
        </Button>
        <span role="status" aria-live="polite" className="text-[13px] text-muted-foreground">
          {status}
        </span>
      </div>
    </form>
  );
}

function TrustSection({ project }: { project: Project }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const setTrust = useSetTrust(project.id);
  const [pending, setPending] = useState<boolean | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const confirm = () => {
    if (pending === null) return;
    const next = pending;
    setTrust.mutate(next, {
      onSuccess: () => setStatus(next ? t('build.settings.trustGranted') : t('build.settings.trustRevoked')),
      onError: (error) => setStatus(errorMessage(error)),
      onSettled: () => setPending(null),
    });
  };

  return (
    <FieldSet>
      <FieldLegend>{t('settings.sections.trust')}</FieldLegend>
      <Field orientation="horizontal">
        <Switch
          id="project-trust"
          checked={setTrust.isPending ? !!setTrust.variables : project.trusted}
          disabled={setTrust.isPending}
          // Never toggles directly: both granting and revoking ask for confirmation.
          onCheckedChange={(next) => setPending(next)}
        />
        <FieldContent>
          <FieldLabel htmlFor="project-trust">{t('settings.project.trust')}</FieldLabel>
          <FieldDescription>{t('settings.project.trustDescription')}</FieldDescription>
        </FieldContent>
      </Field>
      {!project.trusted && (
        <p className="flex items-center gap-2 text-[13px] text-warning">
          <ShieldAlertIcon aria-hidden className="size-4" />
          {t('projects.untrustedHint')}
        </p>
      )}
      <span role="status" aria-live="polite" className="text-[13px] text-muted-foreground">
        {status}
      </span>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && !setTrust.isPending && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending ? t('build.dialogs.trustTitle') : t('build.dialogs.revokeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending
                ? t('build.dialogs.trustDescription', { name: project.displayName })
                : t('build.dialogs.revokeDescription', { name: project.displayName })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant={pending ? 'default' : 'destructive'}
              onClick={(event) => {
                event.preventDefault();
                confirm();
              }}
            >
              {pending ? t('build.dialogs.grantConfirm') : t('build.dialogs.revokeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </FieldSet>
  );
}
