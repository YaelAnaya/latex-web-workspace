import { CheckIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { GitIdentity, GitStatus } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { useGitCommit } from '../api';
import { GIT_ERROR, isGitErrorCode } from '../lib/errors';
import { COMMIT_MESSAGE_MAX, MESSAGE_ERROR, validateCommitMessage } from '../lib/validation';
import { IdentityDialog } from './IdentityDialog';

/**
 * Commit message + button. Sends `expectedStatusToken` from the status being
 * displayed; if the stage changed meanwhile the server answers 409
 * GIT_STATUS_CHANGED, the status is refetched, the message is kept and the
 * user must acknowledge the new staged list before committing again.
 */
export function CommitForm({ projectId, status }: { projectId: string; status: GitStatus }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const commit = useGitCommit(projectId);
  const [message, setMessage] = useState('');
  const [identityOpen, setIdentityOpen] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const [lastCommit, setLastCommit] = useState<string | null>(null);

  const validation = validateCommitMessage(message);
  const blocked = status.blockedReason != null;
  const nothingStaged = (status.staged?.length ?? 0) === 0;
  const canSubmit = status.canCommit && !blocked && !!status.statusToken && validation.valid && !commit.isPending && !needsReview;

  const send = (identity?: GitIdentity, remember = false) => {
    if (!status.statusToken) return;
    setLastCommit(null);
    commit.mutate(
      {
        message: validation.message,
        expectedStatusToken: status.statusToken,
        rememberIdentity: identity ? remember : false,
        ...(identity ? { identity } : {}),
      },
      {
        onSuccess: (result) => {
          setMessage('');
          setNeedsReview(false);
          setIdentityOpen(false);
          setLastCommit(result.commit.shortHash);
        },
        onError: (error) => {
          if (isGitErrorCode(error, GIT_ERROR.STATUS_CHANGED)) {
            setNeedsReview(true);
            setIdentityOpen(false);
          } else if (isGitErrorCode(error, GIT_ERROR.IDENTITY_REQUIRED)) {
            setIdentityOpen(true);
          } else {
            setIdentityOpen(false);
          }
        },
      },
    );
  };

  const submit = () => {
    if (!canSubmit) return;
    if (!status.identity) setIdentityOpen(true);
    else send();
  };

  const statusChanged = isGitErrorCode(commit.error, GIT_ERROR.STATUS_CHANGED);
  const failure = commit.isError && !statusChanged && !isGitErrorCode(commit.error, GIT_ERROR.IDENTITY_REQUIRED) ? errorMessage(commit.error) : null;
  const identityError = commit.isError && isGitErrorCode(commit.error, GIT_ERROR.IDENTITY_REQUIRED) ? t('workspace.git.commit.identityRequired') : null;

  let hint: string | null = null;
  if (blocked) hint = t('workspace.git.commit.blocked');
  else if (nothingStaged && status.repository) hint = t('workspace.git.commit.nothingStaged');

  return (
    <form
      className="grid gap-1.5 px-3 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label htmlFor="git-commit-message" className="sr-only">
        {t('workspace.git.commit.label')}
      </label>
      <textarea
        id="git-commit-message"
        value={message}
        rows={3}
        placeholder={t('workspace.git.commit.placeholder')}
        aria-invalid={validation.error === MESSAGE_ERROR.TOO_LONG ? true : undefined}
        aria-describedby="git-commit-feedback"
        onChange={(event) => {
          setMessage(event.target.value);
          setLastCommit(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
        }}
        className="min-h-16 w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30"
      />
      <div id="git-commit-feedback" className="grid gap-1 text-[12px]">
        {validation.error === MESSAGE_ERROR.TOO_LONG && <p className="text-error">{t('workspace.git.commit.tooLong', { max: COMMIT_MESSAGE_MAX })}</p>}
        {validation.subjectTooLong && <p className="text-warning">{t('workspace.git.commit.subjectLong', { count: validation.subjectLength })}</p>}
        {hint && <p className="text-muted-foreground">{hint}</p>}
        {needsReview && (
          <div role="alert" className="grid gap-1.5 rounded-md border border-border p-2 text-warning">
            <p>{t('workspace.git.commit.statusChanged')}</p>
            <Button type="button" size="xs" variant="outline" className="justify-self-start text-foreground" onClick={() => setNeedsReview(false)}>
              {t('workspace.git.commit.statusChangedAck')}
            </Button>
          </div>
        )}
        {failure && (
          <p role="alert" className="text-error">
            {failure}
          </p>
        )}
        {lastCommit && (
          <p role="status" className="flex items-center gap-1 text-success">
            <CheckIcon aria-hidden className="size-3.5" />
            {t('workspace.git.commit.success', { hash: lastCommit })}
          </p>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className={cn('text-[12px] tabular-nums text-muted-foreground', validation.error === MESSAGE_ERROR.TOO_LONG && 'text-error')}>
          {t('workspace.git.commit.counter', { count: validation.message.length, max: COMMIT_MESSAGE_MAX })}
        </span>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {commit.isPending && <Spinner data-icon="inline-start" />}
          {commit.isPending ? t('workspace.git.commit.committing') : t('workspace.git.commit.button')}
        </Button>
      </div>
      <IdentityDialog
        open={identityOpen}
        onOpenChange={setIdentityOpen}
        pending={commit.isPending}
        error={identityError}
        onSubmit={(identity, remember) => send(identity, remember)}
      />
    </form>
  );
}
