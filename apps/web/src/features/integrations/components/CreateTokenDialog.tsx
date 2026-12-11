import { isApiError } from '@latexws/api-client';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useProjects } from '@/features/projects/api';
import type { TokenCreated, TokenScope } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { cn } from '@/lib/utils';
import { useCreateToken } from '../api';
import {
  DRAFT_ERROR,
  emptyDraft,
  LABEL_MAX,
  REQUIRED_SCOPES,
  SCOPE_I18N,
  SENSITIVE_SCOPES,
  selectableScopes,
  toggleScope,
  toRequest,
  TOKEN_KINDS,
  TTL_OPTIONS,
  validateDraft,
  withKind,
  type DraftError,
  type TokenDraft,
  type TokenKind,
} from '../lib/scopes';

export const NATIVE_SELECT_CLASS =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

export interface CreatedToken {
  created: TokenCreated;
  draft: TokenDraft;
  projectName: string | null;
}

/**
 * Token creation form (FR-16). MCP tokens require a project and start read-only;
 * the plaintext token comes back once and is handed to `onCreated`.
 */
export function CreateTokenDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (result: CreatedToken) => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('integrations.tokens.dialog.title')}</DialogTitle>
          <DialogDescription>{t('integrations.tokens.dialog.description')}</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open: reopening starts from the read-only defaults. */}
        {open && <CreateTokenForm onCancel={() => onOpenChange(false)} onCreated={onCreated} />}
      </DialogContent>
    </Dialog>
  );
}

function CreateTokenForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (result: CreatedToken) => void }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const ids = useId();
  const projects = useProjects();
  const create = useCreateToken();
  const [draft, setDraft] = useState<TokenDraft>(() => emptyDraft());
  const [submitted, setSubmitted] = useState(false);

  const errors = validateDraft(draft);
  const has = (error: DraftError) => submitted && errors.includes(error);
  const isMcp = draft.kind === TOKEN_KINDS.MCP;

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    if (errors.length > 0 || create.isPending) return;
    const projectName = projects.data?.find((p) => p.id === draft.projectId)?.displayName ?? null;
    create.mutate(toRequest(draft), { onSuccess: (created) => onCreated({ created, draft, projectName }) });
  };

  return (
    <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-col gap-4 overflow-auto px-0.5">
      <FieldGroup>
        <Field>
          <FieldLabel id={`${ids}-kind`}>{t('integrations.tokens.dialog.kind')}</FieldLabel>
          <div role="radiogroup" aria-labelledby={`${ids}-kind`} className="flex gap-4 text-sm">
            {([TOKEN_KINDS.MCP, TOKEN_KINDS.CLI] as const).map((kind: TokenKind) => (
              <label key={kind} className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name={`${ids}-kind`}
                  value={kind}
                  checked={draft.kind === kind}
                  onChange={() => setDraft((d) => withKind(d, kind))}
                  className="accent-primary"
                />
                {t(kind === TOKEN_KINDS.MCP ? 'integrations.tokens.dialog.kindMcp' : 'integrations.tokens.dialog.kindCli')}
              </label>
            ))}
          </div>
        </Field>

        <Field data-invalid={has(DRAFT_ERROR.LABEL_REQUIRED) || has(DRAFT_ERROR.LABEL_TOO_LONG)}>
          <FieldLabel htmlFor={`${ids}-label`}>{t('integrations.tokens.dialog.label')}</FieldLabel>
          <Input
            id={`${ids}-label`}
            value={draft.label}
            maxLength={LABEL_MAX + 20}
            placeholder={t('integrations.tokens.dialog.labelPlaceholder')}
            autoComplete="off"
            aria-invalid={has(DRAFT_ERROR.LABEL_REQUIRED) || has(DRAFT_ERROR.LABEL_TOO_LONG)}
            onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
          />
          {has(DRAFT_ERROR.LABEL_REQUIRED) && <FieldError>{t('integrations.tokens.dialog.errors.labelRequired')}</FieldError>}
          {has(DRAFT_ERROR.LABEL_TOO_LONG) && <FieldError>{t('integrations.tokens.dialog.errors.labelTooLong')}</FieldError>}
        </Field>

        <Field data-invalid={has(DRAFT_ERROR.PROJECT_REQUIRED)}>
          <FieldLabel htmlFor={`${ids}-project`}>{t('integrations.tokens.dialog.project')}</FieldLabel>
          <select
            id={`${ids}-project`}
            value={draft.projectId ?? ''}
            aria-invalid={has(DRAFT_ERROR.PROJECT_REQUIRED)}
            aria-required={isMcp}
            onChange={(e) => setDraft((d) => ({ ...d, projectId: e.target.value === '' ? null : e.target.value }))}
            className={cn(NATIVE_SELECT_CLASS, has(DRAFT_ERROR.PROJECT_REQUIRED) && 'border-destructive')}
          >
            <option value="">{t(isMcp ? 'integrations.tokens.dialog.projectPlaceholder' : 'integrations.tokens.dialog.projectAny')}</option>
            {(projects.data ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                {project.displayName}
              </option>
            ))}
          </select>
          <FieldDescription>{t(isMcp ? 'integrations.tokens.dialog.projectMcpHelp' : 'integrations.tokens.dialog.projectCliHelp')}</FieldDescription>
          {projects.isError && <FieldError>{t('integrations.tokens.dialog.projectsLoadError')}</FieldError>}
          {has(DRAFT_ERROR.PROJECT_REQUIRED) && <FieldError>{t('integrations.tokens.dialog.errors.projectRequired')}</FieldError>}
        </Field>

        <FieldSet>
          <FieldLegend variant="label">{t('integrations.tokens.dialog.scopes')}</FieldLegend>
          <FieldDescription>{t(isMcp ? 'integrations.tokens.dialog.scopesMcpHelp' : 'integrations.tokens.dialog.scopesCliHelp')}</FieldDescription>
          <ul className="flex flex-col gap-2">
            {selectableScopes(draft.kind).map((scope) => (
              <ScopeRow
                key={scope}
                id={`${ids}-scope-${scope}`}
                scope={scope}
                checked={draft.scopes.includes(scope)}
                locked={REQUIRED_SCOPES.includes(scope)}
                onChange={(on) => setDraft((d) => toggleScope(d, scope, on))}
              />
            ))}
          </ul>
          {has(DRAFT_ERROR.NO_SCOPES) && <FieldError>{t('integrations.tokens.dialog.errors.noScopes')}</FieldError>}
        </FieldSet>

        <Field>
          <FieldLabel htmlFor={`${ids}-ttl`}>{t('integrations.tokens.dialog.ttl')}</FieldLabel>
          <select id={`${ids}-ttl`} value={draft.ttlId} onChange={(e) => setDraft((d) => ({ ...d, ttlId: e.target.value }))} className={NATIVE_SELECT_CLASS}>
            {TTL_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {t(`integrations.tokens.dialog.ttlOptions.${option.id as '7d'}`)}
              </option>
            ))}
          </select>
        </Field>
      </FieldGroup>

      {create.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            {t('integrations.tokens.dialog.createError')}: {isApiError(create.error) ? create.error.detail || errorMessage(create.error) : errorMessage(create.error)}
          </AlertDescription>
        </Alert>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending && <Spinner role="presentation" aria-label={undefined} data-icon="inline-start" />}
          {t(create.isPending ? 'integrations.tokens.dialog.submitting' : 'integrations.tokens.dialog.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ScopeRow({ id, scope, checked, locked, onChange }: { id: string; scope: TokenScope; checked: boolean; locked: boolean; onChange: (on: boolean) => void }) {
  const { t } = useTranslation();
  const sensitive = SENSITIVE_SCOPES.has(scope);
  return (
    <li className="flex items-start gap-2">
      <Checkbox id={id} checked={checked} disabled={locked} onCheckedChange={(value) => onChange(value === true)} className="mt-0.5" />
      <label htmlFor={id} className="flex min-w-0 flex-col text-sm leading-snug">
        <span className="font-medium">
          {t(`integrations.tokens.scopes.${SCOPE_I18N[scope]}.label`)} <code className="font-mono text-[11px] font-normal text-muted-foreground">{scope}</code>
          {locked && <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">({t('integrations.tokens.dialog.scopeRequired')})</span>}
          {sensitive && <span className="ml-1.5 text-[11px] font-normal text-warning">({t('integrations.tokens.dialog.sensitive')})</span>}
        </span>
        <span className="text-[12px] text-muted-foreground">{t(`integrations.tokens.scopes.${SCOPE_I18N[scope]}.description`)}</span>
      </label>
    </li>
  );
}
