import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSetGitIdentity } from '@/features/git/api';
import { validateIdentity, type IdentityError } from '@/features/git/lib/validation';
import type { GitIdentity } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';

/**
 * App-wide commit identity, edited in place. Starts from the saved identity (mount it once that
 * has loaded); Save is enabled only when a field changed.
 */
export function GitIdentityForm({ identity }: { identity: GitIdentity | null }) {
  const { t } = useTranslation();
  const ids = useId();
  const errorMessage = useErrorMessage();
  const save = useSetGitIdentity();
  const [name, setName] = useState(identity?.name ?? '');
  const [email, setEmail] = useState(identity?.email ?? '');
  const [submitted, setSubmitted] = useState(false);
  const validation = validateIdentity({ name, email });
  const dirty = name !== (identity?.name ?? '') || email !== (identity?.email ?? '');
  const fieldError = (code: IdentityError | null) => (code && submitted ? t(`editor.git.identity.errors.${code}`) : null);
  const nameError = fieldError(validation.nameError);
  const emailError = fieldError(validation.emailError);
  const status = save.isError ? errorMessage(save.error) : save.isSuccess && !dirty ? t('views.config.identitySaved') : '';

  return (
    <form
      noValidate
      className="grid max-w-lg gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (validation.valid && !save.isPending) save.mutate(validation.identity);
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
        <div className="grid content-start gap-1.5">
          <label htmlFor={`${ids}-name`} className="text-[12px] text-muted-foreground">
            {t('editor.git.identity.name')}
          </label>
          <Input
            id={`${ids}-name`}
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${ids}-name-error` : undefined}
          />
          {nameError && (
            <p id={`${ids}-name-error`} className="text-[12px] text-error">
              {nameError}
            </p>
          )}
        </div>
        <div className="grid content-start gap-1.5">
          <label htmlFor={`${ids}-email`} className="text-[12px] text-muted-foreground">
            {t('editor.git.identity.email')}
          </label>
          <Input
            id={`${ids}-email`}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? `${ids}-email-error` : undefined}
          />
          {emailError && (
            <p id={`${ids}-email-error`} className="text-[12px] text-error">
              {emailError}
            </p>
          )}
        </div>
      </div>
      <div className="flex min-h-8 items-center gap-3">
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          {t('views.config.identitySave')}
        </Button>
        <span role="status" className={save.isError ? 'text-[12px] text-error' : 'text-[12px] text-muted-foreground'}>
          {status}
        </span>
      </div>
    </form>
  );
}
