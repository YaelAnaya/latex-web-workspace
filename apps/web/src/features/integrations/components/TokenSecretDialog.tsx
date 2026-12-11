import { CheckIcon, CopyIcon, TriangleAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cliProfileName, mcpClientConfig, profileAddCommands, suggestProfileName, TOKEN_KINDS } from '../lib/scopes';
import type { CreatedToken } from './CreateTokenDialog';

/**
 * The plaintext token, shown exactly once (FR-16). It lives only in `created`
 * (component state of the caller): closing the dialog drops it. Never persisted.
 */
export function TokenSecretDialog({ created, onClose }: { created: CreatedToken | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={created !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl"
        // A stray click outside must not lose the only copy of the secret.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t('integrations.tokens.secret.title')}</DialogTitle>
          <DialogDescription>{created?.created.principal.label}</DialogDescription>
        </DialogHeader>
        {created && <SecretBody created={created} />}
        <DialogFooter className="items-center sm:justify-between">
          <p className="text-[12px] text-muted-foreground">{t('integrations.tokens.secret.closeNotice')}</p>
          <Button onClick={onClose}>{t('integrations.tokens.secret.done')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SecretBody({ created }: { created: CreatedToken }) {
  const { t } = useTranslation();
  const ids = useId();
  const [profile, setProfile] = useState(() => suggestProfileName(created.created.principal.label));
  const profileName = cliProfileName(profile);
  const commands = profileAddCommands(profileName);
  const isMcp = created.draft.kind === TOKEN_KINDS.MCP;

  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-auto px-0.5">
      <Alert className="border-warning/60">
        <TriangleAlertIcon className="text-warning" />
        <AlertDescription>{t('integrations.tokens.secret.warning')}</AlertDescription>
      </Alert>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-token`}>{t('integrations.tokens.secret.token')}</Label>
        <div className="flex gap-2">
          <Input id={`${ids}-token`} readOnly value={created.created.token} data-testid="token-secret" className="font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={created.created.token} label={t('integrations.tokens.secret.copy')} />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-profile`}>{t('integrations.tokens.secret.profile')}</Label>
        <Input id={`${ids}-profile`} value={profile} autoComplete="off" onChange={(e) => setProfile(e.target.value)} className="font-mono" />
      </div>

      <section className="flex flex-col gap-1.5">
        <h3 className="text-sm font-medium">{t('integrations.tokens.secret.storeTitle')}</h3>
        <p className="text-[12px] text-muted-foreground">{t('integrations.tokens.secret.storeDescription')}</p>
        <p className="text-[12px] font-medium">{t('integrations.tokens.secret.storeClipboard')}</p>
        <pre className="overflow-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-[12px]" data-testid="profile-command">
          <code>{commands.clipboard}</code>
        </pre>
        <p className="text-[12px] font-medium">{t('integrations.tokens.secret.storePortable')}</p>
        <pre className="overflow-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-[12px]" data-testid="profile-command-portable">
          <code>{commands.portable}</code>
        </pre>
      </section>

      {isMcp && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium">{t('integrations.tokens.secret.mcpTitle')}</h3>
          <p className="text-[12px] text-muted-foreground">{t('integrations.tokens.secret.mcpDescription')}</p>
          <pre className="overflow-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-[12px]" data-testid="mcp-config">
            <code>{mcpClientConfig(profileName)}</code>
          </pre>
          <div>
            <CopyButton text={mcpClientConfig(profileName)} label={t('integrations.tokens.secret.copyConfig')} withLabel />
          </div>
        </section>
      )}
    </div>
  );
}

function CopyButton({ text, label, withLabel = false }: { text: string; label: string; withLabel?: boolean }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <>
      <Button type="button" variant="outline" size={withLabel ? 'sm' : 'default'} aria-label={withLabel ? undefined : label} onClick={() => void copy()}>
        <Icon data-icon={withLabel ? 'inline-start' : undefined} />
        {withLabel && label}
      </Button>
      <span role="status" className="sr-only">
        {copied ? t('integrations.tokens.secret.copied') : ''}
      </span>
    </>
  );
}
