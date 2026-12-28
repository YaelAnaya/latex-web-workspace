import { isApiError } from '@latexws/api-client';
import { ExternalLinkIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InlineError } from '@/components/app/states/InlineError';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { ResearchProvider } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { useResearchProviders, useUpdateResearchProvider } from '../api';
import { PROVIDER_NAMES, type ProviderName } from '../lib/providers';

const KEY_PAGES: Record<ProviderName, string> = { ieee: 'https://developer.ieee.org/', scopus: 'https://dev.elsevier.com/', springer: 'https://dev.springernature.com/' };

/** One provider of the research server (ADR-0011): its key and the statement that enables it. */
export function ProviderSettings({ provider }: { provider: ProviderName }) {
  const { t } = useTranslation();
  const providers = useResearchProviders();
  const saved = providers.data?.find((p) => p.provider === provider);
  if (saved) return <ProviderForm saved={saved} />;
  if (providers.isError) return <InlineError title={t('views.config.research.loadFailed')} error={providers.error} onRetry={() => void providers.refetch()} retrying={providers.isFetching} />;
  return <Skeleton className="h-[116px] max-w-lg" />;
}

function ProviderForm({ saved }: { saved: ResearchProvider }) {
  const { t } = useTranslation();
  const ids = useId();
  const genericError = useErrorMessage();
  const save = useUpdateResearchProvider();
  const { provider } = saved;
  const name = PROVIDER_NAMES[provider];
  const [key, setKey] = useState('');
  const [token, setToken] = useState('');
  const [enabled, setEnabled] = useState(saved.enabled);
  const canEnable = saved.hasKey || key.trim() !== '';
  const dirty = key.trim() !== '' || token.trim() !== '' || enabled !== saved.enabled;

  const update = (change: { enabled: boolean; apiKey?: string | null; institutionToken?: string | null }) =>
    save.mutate(
      { provider, ...change },
      {
        onSuccess: (next) => {
          setKey('');
          setToken('');
          setEnabled(next.enabled);
        },
      },
    );
  const error = !save.isError
    ? null
    : isApiError(save.error) && (save.error.code === 'RESEARCH_KEY_INVALID' || save.error.code === 'VALIDATION_FAILED')
      ? t('views.config.research.keyInvalid')
      : genericError(save.error);
  const state = saved.enabled ? 'active' : saved.hasKey ? 'off' : 'noKey';

  return (
    <form
      noValidate
      aria-label={name}
      className="grid max-w-lg gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!dirty || save.isPending) return;
        update({
          enabled: enabled && canEnable,
          ...(key.trim() ? { apiKey: key.trim() } : {}),
          ...(token.trim() ? { institutionToken: token.trim() } : {}),
        });
      }}
    >
      <SecretField id={`${ids}-key`} label={t('views.config.research.key')} stored={saved.hasKey} value={key} onChange={setKey} invalid={error !== null} describedBy={`${ids}-status`} />
      {provider === 'scopus' && (
        <SecretField
          id={`${ids}-token`}
          label={t('views.config.research.token')}
          stored={saved.hasInstitutionToken}
          value={token}
          onChange={setToken}
          onRemove={() => update({ enabled: saved.enabled, institutionToken: null })}
          removeLabel={t('views.config.research.removeToken')}
          disabled={save.isPending}
        />
      )}
      <div className="flex items-start gap-2">
        <Checkbox id={`${ids}-enabled`} checked={enabled && canEnable} disabled={!canEnable} onCheckedChange={(v) => setEnabled(v === true)} className="mt-0.5" />
        <label htmlFor={`${ids}-enabled`} className="text-[13px] leading-snug text-pretty">
          {t('views.config.research.permission', { name })}
        </label>
      </div>
      <div className="flex min-h-8 flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          {t('views.config.research.save')}
        </Button>
        {saved.hasKey && (
          <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => update({ enabled: false, apiKey: null })}>
            {t('views.config.research.removeKey')}
          </Button>
        )}
        <span id={`${ids}-status`} role="status" className={error ? 'text-[12px] text-error' : 'text-[12px] text-muted-foreground'}>
          {error ?? t(`views.config.research.state.${state}`)}
        </span>
        <a href={KEY_PAGES[provider]} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-[12px] text-primary hover:underline">
          {t('views.config.research.getKey')}
          <ExternalLinkIcon aria-hidden strokeWidth={1.5} className="size-3" />
        </a>
      </div>
    </form>
  );
}

/** A write-only secret: the app can say that one is stored, never which one. */
function SecretField({
  id,
  label,
  stored,
  value,
  onChange,
  onRemove,
  removeLabel,
  invalid = false,
  describedBy,
  disabled,
}: {
  id: string;
  label: string;
  stored: boolean;
  value: string;
  onChange: (value: string) => void;
  onRemove?: () => void;
  removeLabel?: string;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between text-[12px] text-muted-foreground">
        <label htmlFor={id}>{label}</label>
        {stored && onRemove && (
          <button type="button" disabled={disabled} onClick={onRemove} className="outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline">
            {removeLabel}
          </button>
        )}
      </div>
      <Input
        id={id}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        maxLength={200}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={stored ? t('views.config.research.stored') : ''}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      />
    </div>
  );
}
