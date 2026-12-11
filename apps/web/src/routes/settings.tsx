import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { LogOutIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/app/PageHeader';
import { Button } from '@/components/ui/button';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { IntegrationsSettings } from '@/features/integrations/components/IntegrationsSettings';
import { api } from '@/lib/api';
import { logout } from '@/lib/auth';
import { isLanguage, LANGUAGES } from '@/lib/i18n';
import { EDITOR_FONT_SIZE, THEMES, usePreferencesStore, type ThemePreference } from '@/stores/preferences-store';

export function SettingsPage() {
  const { t } = useTranslation();
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const language = usePreferencesStore((s) => s.language);
  const setLanguage = usePreferencesStore((s) => s.setLanguage);
  const fontSize = usePreferencesStore((s) => s.editorFontSize);
  const setFontSize = usePreferencesStore((s) => s.setEditorFontSize);

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <PageHeader title={t('settings.title')} back={{ to: '/projects' }} />
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-8">
        <p className="text-[12px] text-muted-foreground">{t('settings.localOnly')}</p>

        <FieldSet>
          <FieldLegend>{t('settings.sections.general')}</FieldLegend>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="settings-language" className="flex-1">
                {t('settings.language')}
              </FieldLabel>
              <Select value={language} onValueChange={(v) => isLanguage(v) && setLanguage(v)}>
                <SelectTrigger id="settings-language" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={LANGUAGES.ES}>{t('settings.languages.es')}</SelectItem>
                    <SelectItem value={LANGUAGES.EN}>{t('settings.languages.en')}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldTitle>{t('settings.signOut')}</FieldTitle>
                <FieldDescription>{t('settings.signOutDescription')}</FieldDescription>
              </FieldContent>
              <SignOutButton />
            </Field>
          </FieldGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend>{t('settings.sections.appearance')}</FieldLegend>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="settings-theme" className="flex-1">
                {t('settings.theme')}
              </FieldLabel>
              <Select value={theme} onValueChange={(v) => setTheme(v as ThemePreference)}>
                <SelectTrigger id="settings-theme" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {Object.values(THEMES).map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`settings.themes.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend>{t('settings.sections.editor')}</FieldLegend>
          <FieldGroup>
            <Field>
              <div className="flex items-center justify-between">
                <FieldLabel htmlFor="settings-font-size">{t('settings.fontSize')}</FieldLabel>
                <output htmlFor="settings-font-size" className="text-muted-foreground tabular-nums">
                  {t('settings.fontSizeValue', { size: fontSize })}
                </output>
              </div>
              <input
                id="settings-font-size"
                type="range"
                min={EDITOR_FONT_SIZE.MIN}
                max={EDITOR_FONT_SIZE.MAX}
                step={1}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-full accent-primary"
              />
              <FieldDescription>
                {EDITOR_FONT_SIZE.MIN}–{EDITOR_FONT_SIZE.MAX} px
              </FieldDescription>
            </Field>
          </FieldGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend>{t('settings.sections.integrations')}</FieldLegend>
          <IntegrationsSettings />
        </FieldSet>
      </main>
    </div>
  );
}

/** Revokes the browser session (DELETE /auth/session) and returns to /login. */
function SignOutButton() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const signOut = useMutation({
    mutationFn: () => logout(api, queryClient),
    // Even if the request failed the local session state is gone: show the login form.
    onSettled: () => void navigate({ to: '/login' }),
  });
  return (
    <Button variant="outline" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
      <LogOutIcon data-icon="inline-start" />
      {t('settings.signOut')}
    </Button>
  );
}
