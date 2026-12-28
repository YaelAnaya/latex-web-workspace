import { BotIcon, GitCommitHorizontalIcon, InfoIcon, MicroscopeIcon, PaletteIcon, PanelLeftIcon, TypeIcon, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useGitIdentity } from '@/features/git/api';
import { AgentsSettings } from '@/features/integrations/components/AgentsSettings';
import { useHealth } from '@/features/projects/api';
import { ConnectResearch } from '@/features/research/components/ConnectResearch';
import { ProviderSettings } from '@/features/research/components/ProviderForm';
import { PROVIDER_NAMES, PROVIDER_ORDER } from '@/features/research/lib/providers';
import { isLanguage, LANGUAGES } from '@/lib/i18n';
import { EDITOR_FONT_SIZE, THEMES, usePreferencesStore, type ThemePreference } from '@/stores/preferences-store';
import { SIDEBAR_SPACES, useShellStore } from '@/stores/shell-store';
import { GitIdentityForm } from './components/GitIdentityForm';
import { Stepper } from './components/Stepper';
import type { ConfigSectionId, SectionText, SettingText } from './lib/sections';

export interface ConfigSetting extends SettingText {
  /** Control on the right of the label. */
  control?: ReactNode;
  /** Full-width content under the label (forms, the agents panel). */
  body?: ReactNode;
}

export interface ConfigSection extends SectionText<ConfigSetting> {
  icon: LucideIcon;
  summary: string;
}

/** Every /config section with its settings, wired to the preferences, shell store and API. */
export function useConfigSections(): ConfigSection[] {
  const { t } = useTranslation();
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const language = usePreferencesStore((s) => s.language);
  const setLanguage = usePreferencesStore((s) => s.setLanguage);
  const fontSize = usePreferencesStore((s) => s.editorFontSize);
  const setFontSize = usePreferencesStore((s) => s.setEditorFontSize);
  const sidebarSpaces = useShellStore((s) => s.sidebarSpaces);
  const setSidebarSpaces = useShellStore((s) => s.setSidebarSpaces);
  const identity = useGitIdentity();
  const health = useHealth();
  const section = (id: ConfigSectionId, icon: LucideIcon, settings: ConfigSetting[]): ConfigSection => ({
    id,
    icon,
    title: t(`views.config.sections.${id}.title`),
    summary: t(`views.config.sections.${id}.summary`),
    settings,
  });

  return [
    section('appearance', PaletteIcon, [
      {
        label: t('views.config.language'),
        description: t('views.config.browserOnly'),
        control: (
          <Select value={language} onValueChange={(v) => isLanguage(v) && setLanguage(v)}>
            <SelectTrigger id="config-language" aria-label={t('views.config.language')} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={LANGUAGES.ES}>{t('settings.languages.es')}</SelectItem>
                <SelectItem value={LANGUAGES.EN}>{t('settings.languages.en')}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        ),
      },
      {
        label: t('views.config.theme'),
        description: t('views.config.themeDescription'),
        control: (
          <Select value={theme} onValueChange={(v) => setTheme(v as ThemePreference)}>
            <SelectTrigger id="config-theme" aria-label={t('views.config.theme')} className="w-44">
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
        ),
      },
    ]),
    section('editor', TypeIcon, [
      {
        label: t('views.config.fontSize'),
        description: t('views.config.fontSizeDescription', { min: EDITOR_FONT_SIZE.MIN, max: EDITOR_FONT_SIZE.MAX }),
        control: <Stepper id="config-font" label={t('views.config.fontSize')} value={fontSize} min={EDITOR_FONT_SIZE.MIN} max={EDITOR_FONT_SIZE.MAX} unit="px" onChange={setFontSize} />,
      },
    ]),
    section('sidebar', PanelLeftIcon, [
      {
        label: t('views.config.sidebarSpaces'),
        description: t('views.config.sidebarSpacesDescription', { min: SIDEBAR_SPACES.MIN, max: SIDEBAR_SPACES.MAX }),
        control: (
          <Stepper
            id="config-sidebar"
            label={t('views.config.sidebarSpaces')}
            value={sidebarSpaces}
            min={SIDEBAR_SPACES.MIN}
            max={SIDEBAR_SPACES.MAX}
            onChange={setSidebarSpaces}
          />
        ),
      },
    ]),
    section('git', GitCommitHorizontalIcon, [
      {
        label: t('views.config.gitIdentity'),
        description: t('views.config.gitIdentityDescription'),
        // The form starts from the saved identity, so it mounts once that has loaded.
        body: identity.isPending ? <Skeleton className="h-[76px] max-w-lg" /> : <GitIdentityForm identity={identity.data ?? null} />,
      },
    ]),
    section('agents', BotIcon, [{ label: t('views.config.agents'), description: t('views.config.agentsDescription'), body: <AgentsSettings /> }]),
    section('research', MicroscopeIcon, [
      ...PROVIDER_ORDER.map((provider) => ({
        label: PROVIDER_NAMES[provider],
        description: t(`views.config.research.providers.${provider}`),
        body: <ProviderSettings provider={provider} />,
      })),
      { label: t('views.config.research.connect'), description: t('views.config.research.connectDescription'), body: <ConnectResearch /> },
    ]),
    section('about', InfoIcon, [
      {
        label: t('views.config.server'),
        description: t('views.config.serverDescription'),
        control: <span className="font-mono text-[12px] tabular-nums">{health.data?.version ?? '—'}</span>,
      },
    ]),
  ];
}
