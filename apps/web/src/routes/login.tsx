import { isApiError } from '@latexws/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { KeyRoundIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useErrorMessage } from '@/lib/use-error-message';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { HealthIndicator } from '@/features/projects/components/HealthIndicator';
import { api } from '@/lib/api';
import { login } from '@/lib/auth';
import { queryKeys } from '@/lib/query-keys';
import { safeRedirect } from '@/lib/safe-redirect';

const route = getRouteApi('/login');

export function LoginPage() {
  const { t } = useTranslation();
  const search = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const errorMessage = useErrorMessage();
  const [code, setCode] = useState('');

  const mutation = useMutation({
    mutationFn: (value: string) => login(api, value),
    onSuccess: async (session) => {
      queryClient.setQueryData(queryKeys.session(), session);
      await navigate({ href: safeRedirect(search.redirect) });
    },
  });

  const error = mutation.error;
  const invalidCode = isApiError(error) && error.status >= 400 && error.status < 500;
  const message = error ? (invalidCode ? t('login.invalid') : errorMessage(error)) : null;

  return (
    <main id="main" tabIndex={-1} className="grid min-h-full place-items-center bg-surface p-6">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col gap-1">
          <p className="text-[12px] text-muted-foreground">{t('app.name')}</p>
          <h1 className="text-2xl font-semibold tracking-tight">{t('login.title')}</h1>
          <p className="text-muted-foreground">{t('login.description')}</p>
        </div>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) mutation.mutate(code);
          }}
          className="flex flex-col gap-4 rounded-xl border border-border bg-background p-5"
        >
          <FieldGroup>
            <Field data-invalid={message ? true : undefined}>
              <FieldLabel htmlFor="login-code">{t('login.codeLabel')}</FieldLabel>
              <Input
                id="login-code"
                name="code"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                autoFocus
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                aria-invalid={message ? true : undefined}
                aria-describedby="login-code-hint"
                className="h-10 font-mono text-base tracking-[0.2em]"
              />
              <FieldDescription id="login-code-hint">{t('login.codeHint')}</FieldDescription>
              {message && <FieldError>{message}</FieldError>}
            </Field>
          </FieldGroup>
          <Button type="submit" size="lg" disabled={mutation.isPending || !code.trim()}>
            {mutation.isPending ? <Spinner data-icon="inline-start" /> : <KeyRoundIcon data-icon="inline-start" />}
            {mutation.isPending ? t('login.submitting') : t('login.submit')}
          </Button>
        </form>
        <div className="flex flex-col gap-2 text-[12px] text-muted-foreground">
          <p>
            {t('login.regenerateHint')}
          </p>
          <HealthIndicator />
        </div>
      </div>
    </main>
  );
}
