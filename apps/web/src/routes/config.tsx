import { BotIcon, GitCommitHorizontalIcon, LanguagesIcon, MinusIcon, PaletteIcon, PanelLeftIcon, PlusIcon, ServerIcon, Settings2Icon, TypeIcon, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useGitIdentity, useSetGitIdentity } from '@/features/git/api';
import { IdentityDialog } from '@/features/git/components/IdentityDialog';
import { AgentsSettings } from '@/features/integrations/components/AgentsSettings';
import { useHealth } from '@/features/projects/api';
import { FilterInput, ViewHeader, ViewTabs } from '@/features/shell/ViewHeader';
import { isLanguage, LANGUAGES } from '@/lib/i18n';
import { useErrorMessage } from '@/lib/use-error-message';
import { EDITOR_FONT_SIZE, THEMES, usePreferencesStore, type ThemePreference } from '@/stores/preferences-store';
import { SIDEBAR_WORKSPACES, useShellStore } from '@/stores/shell-store';

interface Row {
  id: string;
  icon: LucideIcon;
  label: string;
  description: string;
  value: ReactNode;
}

/** Number field with square − / + steppers. */
function Stepper({ id, value, min, max, unit, onChange }: { id: string; value: number; min: number; max: number; unit?: string; onChange: (v: number) => void }) {
  const { t } = useTranslation();
  const btn = 'grid size-8 place-items-center border border-input text-muted-foreground transition-transform duration-100 ease-out hover:bg-muted hover:text-foreground active:scale-[0.96] disabled:opacity-40';
  return (
    <div className="flex items-center">
      <button type="button" aria-label={t('views.config.decrease')} disabled={value <= min} onClick={() => onChange(value - 1)} className={btn}>
        <MinusIcon aria-hidden className="size-3.5" />
      </button>
      <output id={id} className="grid h-8 w-16 place-items-center border-y border-input text-[13px] tabular-nums">
        {value}
        {unit && <span className="sr-only"> {unit}</span>}
      </output>
      <button type="button" aria-label={t('views.config.increase')} disabled={value >= max} onClick={() => onChange(value + 1)} className={btn}>
        <PlusIcon aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

/** /config: every setting as a row (Setting │ Value │ Description), edited in place. */
export function ConfigPage() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const language = usePreferencesStore((s) => s.language);
  const setLanguage = usePreferencesStore((s) => s.setLanguage);
  const fontSize = usePreferencesStore((s) => s.editorFontSize);
  const setFontSize = usePreferencesStore((s) => s.setEditorFontSize);
  const sidebarWorkspaces = useShellStore((s) => s.sidebarWorkspaces);
  const setSidebarWorkspaces = useShellStore((s) => s.setSidebarWorkspaces);
  const identity = useGitIdentity();
  const setIdentity = useSetGitIdentity();
  const health = useHealth();
  const [identityOpen, setIdentityOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [query, setQuery] = useState('');

  const rows: Row[] = [
    {
      id: 'language',
      icon: LanguagesIcon,
      label: t('views.config.language'),
      description: t('views.config.browserOnly'),
      value: (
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
      id: 'theme',
      icon: PaletteIcon,
      label: t('views.config.theme'),
      description: t('views.config.browserOnly'),
      value: (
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
    {
      id: 'font',
      icon: TypeIcon,
      label: t('views.config.fontSize'),
      description: t('views.config.fontSizeDescription', { min: EDITOR_FONT_SIZE.MIN, max: EDITOR_FONT_SIZE.MAX }),
      value: <Stepper id="config-font" value={fontSize} min={EDITOR_FONT_SIZE.MIN} max={EDITOR_FONT_SIZE.MAX} unit="px" onChange={setFontSize} />,
    },
    {
      id: 'sidebar',
      icon: PanelLeftIcon,
      label: t('views.config.sidebarWorkspaces'),
      description: t('views.config.sidebarWorkspacesDescription', { min: SIDEBAR_WORKSPACES.MIN, max: SIDEBAR_WORKSPACES.MAX }),
      value: <Stepper id="config-sidebar" value={sidebarWorkspaces} min={SIDEBAR_WORKSPACES.MIN} max={SIDEBAR_WORKSPACES.MAX} onChange={setSidebarWorkspaces} />,
    },
    {
      id: 'git',
      icon: GitCommitHorizontalIcon,
      label: t('views.config.gitIdentity'),
      description: t('views.config.gitIdentityDescription'),
      value: (
        <span className="flex min-w-0 items-center gap-3">
          <span className="min-w-0 truncate">
            {identity.data ? (
              <>
                {identity.data.name} <span className="text-muted-foreground">&lt;{identity.data.email}&gt;</span>
              </>
            ) : (
              <span className="text-muted-foreground">{t('views.config.gitIdentityNone')}</span>
            )}
          </span>
          <Button size="sm" variant="outline" onClick={() => setIdentityOpen(true)}>
            {t('views.config.edit')}
          </Button>
        </span>
      ),
    },
    {
      id: 'agents',
      icon: BotIcon,
      label: t('views.config.agents'),
      description: t('views.config.agentsDescription'),
      value: (
        <Button size="sm" variant="outline" onClick={() => setAgentsOpen(true)}>
          {t('views.config.configure')}
        </Button>
      ),
    },
    {
      id: 'server',
      icon: ServerIcon,
      label: t('views.config.server'),
      description: t('views.config.serverDescription'),
      value: <span className="font-mono text-[12px] tabular-nums">{health.data?.version ?? '—'}</span>,
    },
  ];
  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => !q || `${r.label} ${r.description}`.toLowerCase().includes(q));
  const cell = 'h-11 border-b border-border/70 px-3 align-middle';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewHeader
        icon={Settings2Icon}
        title={t('views.config.title')}
        toolbar={
          <>
            <ViewTabs tabs={[{ id: 'all', label: t('views.tabs.all'), count: rows.length }]} value="all" onChange={() => undefined} />
            <span className="truncate px-2 text-[12px] text-muted-foreground">{t('views.config.description')}</span>
            <FilterInput value={query} onChange={setQuery} placeholder={t('views.filter')} />
          </>
        }
      />
      <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        <table aria-label={t('views.config.title')} className="w-full border-separate border-spacing-0 text-[13px]">
          <thead className="sticky top-0 z-10 bg-background text-left text-[12px] text-muted-foreground">
            <tr>
              <th scope="col" className={`${cell} h-8 w-[30%] border-border pl-4 font-normal`}>
                {t('views.config.columns.setting')}
              </th>
              <th scope="col" className={`${cell} h-8 w-[34%] border-border font-normal`}>
                {t('views.config.columns.value')}
              </th>
              <th scope="col" className={`${cell} h-8 border-border font-normal`}>
                {t('views.config.columns.description')}
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ id, icon: Icon, label, description, value }) => (
              <tr key={id} className="hover:bg-surface">
                <th scope="row" className={`${cell} pl-4 text-left font-normal`}>
                  <span className="flex items-center gap-2">
                    <Icon aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" />
                    {label}
                  </span>
                </th>
                <td className={cell}>{value}</td>
                <td className={`${cell} text-[12.5px] text-muted-foreground text-pretty`}>{description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </main>
      <IdentityDialog
        open={identityOpen}
        onOpenChange={setIdentityOpen}
        pending={setIdentity.isPending}
        error={setIdentity.isError ? errorMessage(setIdentity.error) : null}
        onSubmit={(value) => setIdentity.mutate(value, { onSuccess: () => setIdentityOpen(false) })}
      />
      <Dialog open={agentsOpen} onOpenChange={setAgentsOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('views.config.agents')}</DialogTitle>
          </DialogHeader>
          <AgentsSettings />
        </DialogContent>
      </Dialog>
    </div>
  );
}
