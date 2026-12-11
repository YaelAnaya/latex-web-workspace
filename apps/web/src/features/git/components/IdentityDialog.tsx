import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import type { GitIdentity } from '@/lib/api-contract';
import { validateIdentity, type IdentityError } from '../lib/validation';

export interface IdentityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  /** Message of a failed attempt, shown inside the dialog. */
  error?: string | null;
  onSubmit: (identity: GitIdentity, remember: boolean) => void;
}

/** First-commit prompt for the author name/email (never read from the host's Git configuration). */
export function IdentityDialog({ open, onOpenChange, pending, error, onSubmit }: IdentityDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">{open && <IdentityForm pending={pending} error={error ?? null} onSubmit={onSubmit} onCancel={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function IdentityForm({ pending, error, onSubmit, onCancel }: { pending: boolean; error: string | null; onSubmit: IdentityDialogProps['onSubmit']; onCancel: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [remember, setRemember] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const validation = validateIdentity({ name, email });
  const errorText = (code: IdentityError | null) => (code && submitted ? t(`workspace.git.identity.errors.${code}`) : null);
  const nameError = errorText(validation.nameError);
  const emailError = errorText(validation.emailError);

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (validation.valid && !pending) onSubmit(validation.identity, remember);
      }}
    >
      <DialogHeader>
        <DialogTitle>{t('workspace.git.identity.title')}</DialogTitle>
        <DialogDescription>{t('workspace.git.identity.description')}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <label htmlFor="git-identity-name" className="text-[13px] font-medium">
          {t('workspace.git.identity.name')}
        </label>
        <Input id="git-identity-name" autoComplete="name" autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? 'git-identity-name-error' : undefined} />
        {nameError && (
          <p id="git-identity-name-error" className="text-[12px] text-error">
            {nameError}
          </p>
        )}
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="git-identity-email" className="text-[13px] font-medium">
          {t('workspace.git.identity.email')}
        </label>
        <Input id="git-identity-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={emailError ? true : undefined} aria-describedby={emailError ? 'git-identity-email-error' : undefined} />
        {emailError && (
          <p id="git-identity-email-error" className="text-[12px] text-error">
            {emailError}
          </p>
        )}
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-4 accent-primary" />
        {t('workspace.git.identity.remember')}
      </label>
      {error && (
        <p role="alert" className="text-[12px] text-error">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('workspace.git.identity.cancel')}
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner data-icon="inline-start" />}
          {t('workspace.git.identity.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
