import { KeyRoundIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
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
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useProjects } from '@/features/projects/api';
import type { PrincipalInfo } from '@/lib/api-contract';
import { formatDateTime } from '@/lib/format';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { useRevokeToken, useTokens } from '../api';
import { SCOPE_I18N, tokenState, TOKEN_STATE } from '../lib/scopes';
import { CreateTokenDialog, type CreatedToken } from './CreateTokenDialog';
import { TokenSecretDialog } from './TokenSecretDialog';

/**
 * Settings › Integrations (FR-16, UX brief §8): list, create (read-only by
 * default, project-bound for MCP), show the secret once, revoke with confirmation.
 */
export function IntegrationsSettings() {
  const { t } = useTranslation();
  const tokens = useTokens(true);
  const [createOpen, setCreateOpen] = useState(false);
  // The only place the plaintext secret lives; set to null on close.
  const [created, setCreated] = useState<CreatedToken | null>(null);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">{t('integrations.tokens.intro')}</p>
        <Button size="sm" className="shrink-0" onClick={() => setCreateOpen(true)}>
          <PlusIcon data-icon="inline-start" />
          {t('integrations.tokens.create')}
        </Button>
      </div>

      {tokens.isError && !tokens.data ? (
        <ErrorState title={t('integrations.tokens.loadError')} error={tokens.error} onRetry={() => void tokens.refetch()} />
      ) : !tokens.data ? (
        <LoadingState />
      ) : tokens.data.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <KeyRoundIcon />
            </EmptyMedia>
            <EmptyTitle>{t('integrations.tokens.empty')}</EmptyTitle>
            <EmptyDescription>{t('integrations.tokens.emptyDescription')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <TokenList tokens={tokens.data} />
      )}

      <CreateTokenDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(result) => {
          setCreateOpen(false);
          setCreated(result);
        }}
      />
      <TokenSecretDialog created={created} onClose={() => setCreated(null)} />
    </div>
  );
}

function TokenList({ tokens }: { tokens: PrincipalInfo[] }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const projects = useProjects();
  const revoke = useRevokeToken();
  const [target, setTarget] = useState<PrincipalInfo | null>(null);
  const [now] = useState(() => Date.now());

  const projectName = (token: PrincipalInfo): string => {
    if (!token.projectId) return t('integrations.tokens.allProjects');
    return projects.data?.find((p) => p.id === token.projectId)?.displayName ?? t('integrations.tokens.unknownProject');
  };

  return (
    <>
      {revoke.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            {t('integrations.tokens.revokeError')}: {errorMessage(revoke.error)}
          </AlertDescription>
        </Alert>
      )}
      <ul aria-label={t('integrations.tokens.listLabel')} className="flex flex-col gap-2">
        {tokens.map((token) => (
          <TokenCard key={token.id} token={token} projectName={projectName(token)} now={now} onRevoke={() => setTarget(token)} />
        ))}
      </ul>
      <AlertDialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('integrations.tokens.revokeTitle', { label: target?.label ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('integrations.tokens.revokeDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (target) revoke.mutate(target.id);
                setTarget(null);
              }}
            >
              {t('integrations.tokens.revokeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function TokenCard({ token, projectName, now, onRevoke }: { token: PrincipalInfo; projectName: string; now: number; onRevoke: () => void }) {
  const { t, i18n } = useTranslation();
  const state = tokenState(token, now);
  return (
    <li className={cn('flex flex-col gap-2 rounded-lg border border-border p-3', state !== TOKEN_STATE.ACTIVE && 'opacity-70')} data-state={state}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium" title={token.label}>
          {token.label}
        </span>
        <Badge variant="outline">{t(`integrations.tokens.kind.${token.kind}`)}</Badge>
        <Badge variant="outline" className={cn(state === TOKEN_STATE.ACTIVE ? 'text-success' : 'text-muted-foreground')}>
          {t(`integrations.tokens.status.${state}`)}
        </Badge>
        {state === TOKEN_STATE.ACTIVE && (
          <Button variant="outline" size="sm" aria-label={t('integrations.tokens.revokeAria', { label: token.label })} onClick={onRevoke}>
            {t('integrations.tokens.revoke')}
          </Button>
        )}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[12px]">
        <dt className="text-muted-foreground">{t('integrations.tokens.fields.project')}</dt>
        <dd>{projectName}</dd>
        <dt className="text-muted-foreground">{t('integrations.tokens.fields.scopes')}</dt>
        <dd className="flex flex-wrap gap-1">
          {token.scopes.map((scope) => (
            <code key={scope} title={t(`integrations.tokens.scopes.${SCOPE_I18N[scope]}.description`)} className="rounded bg-muted px-1 font-mono text-[11px]">
              {scope}
            </code>
          ))}
        </dd>
        <dt className="text-muted-foreground">{t('integrations.tokens.fields.expires')}</dt>
        <dd>
          <time dateTime={token.expiresAt}>{formatDateTime(token.expiresAt, i18n.language)}</time>
        </dd>
        <dt className="text-muted-foreground">{t('integrations.tokens.fields.created')}</dt>
        <dd>
          <time dateTime={token.createdAt}>{formatDateTime(token.createdAt, i18n.language)}</time>
        </dd>
      </dl>
    </li>
  );
}
