import { CheckIcon, CopyIcon, InfoIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { useProjects } from '@/features/projects/api';
import {
  isApplyEnabled,
  mcpClientConfig,
  mcpCommandLine,
  MCP_CAPABILITY_ORDER,
  MCP_FLAGS,
  READ_ONLY_SELECTION,
  toggleCapability,
  type McpSelection,
} from '../lib/mcp-command';

const NATIVE_SELECT_CLASS =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

/**
 * Settings › Agents (MCP). Agents connect through the local `latexws-mcp` stdio adapter;
 * there are no tokens. The checkboxes only decide which tools the adapter exposes (read-only
 * by default); they are not a security boundary against a process with shell access.
 */
export function AgentsSettings() {
  const { t } = useTranslation();
  const ids = useId();
  const projects = useProjects();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [selection, setSelection] = useState<McpSelection>(READ_ONLY_SELECTION);

  const list = projects.data ?? [];
  const project = list.find((p) => p.id === projectId) ?? list[0] ?? null;
  // Unique alias accepted by `--project` (the UUID also works, but is not readable).
  const projectName = project?.rootRelativePath ?? '';

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-muted-foreground">{t('integrations.agents.intro')}</p>

      {projects.isError && !projects.data ? (
        <ErrorState title={t('integrations.agents.projectsLoadError')} error={projects.error} onRetry={() => void projects.refetch()} />
      ) : !projects.data ? (
        <LoadingState />
      ) : !project ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyTitle>{t('integrations.agents.noProjects')}</EmptyTitle>
            <EmptyDescription>{t('integrations.agents.noProjectsDescription')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`${ids}-project`}>{t('integrations.agents.project')}</FieldLabel>
              <select id={`${ids}-project`} value={project.id} onChange={(e) => setProjectId(e.target.value)} className={NATIVE_SELECT_CLASS}>
                {list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
              <FieldDescription>{t('integrations.agents.projectHelp')}</FieldDescription>
            </Field>

            <FieldSet>
              <FieldLegend variant="label">{t('integrations.agents.capabilities')}</FieldLegend>
              <FieldDescription>{t('integrations.agents.capabilitiesHelp')}</FieldDescription>
              <ul className="flex flex-col gap-2">
                {MCP_CAPABILITY_ORDER.map((capability) => {
                  const id = `${ids}-cap-${capability}`;
                  const disabled = capability === 'apply' && !isApplyEnabled(selection);
                  return (
                    <li key={capability} className="flex items-start gap-2">
                      <Checkbox
                        id={id}
                        checked={selection[capability]}
                        disabled={disabled}
                        onCheckedChange={(value) => setSelection((s) => toggleCapability(s, capability, value === true))}
                        className="mt-0.5"
                      />
                      <label htmlFor={id} className="flex min-w-0 flex-col text-sm leading-snug">
                        <span className="font-medium">
                          {t(`integrations.agents.capability.${capability}.label`)}{' '}
                          <code className="font-mono text-[11px] font-normal text-muted-foreground">{MCP_FLAGS[capability]}</code>
                        </span>
                        <span className="text-[12px] text-muted-foreground">{t(`integrations.agents.capability.${capability}.description`)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </FieldSet>
          </FieldGroup>

          <Snippet
            title={t('integrations.agents.command.title')}
            description={t('integrations.agents.command.description')}
            text={mcpCommandLine(projectName, selection)}
            copyLabel={t('integrations.agents.command.copy')}
            testId="mcp-command"
          />
          <Snippet
            title={t('integrations.agents.config.title')}
            description={t('integrations.agents.config.description')}
            text={mcpClientConfig(projectName, selection)}
            copyLabel={t('integrations.agents.config.copy')}
            testId="mcp-config"
          />
        </>
      )}

      <Alert>
        <InfoIcon />
        <AlertTitle>{t('integrations.agents.notes.title')}</AlertTitle>
        <AlertDescription>
          <ul className="flex list-disc flex-col gap-1 pl-4">
            <li>{t('integrations.agents.notes.noTokens')}</li>
            <li>{t('integrations.agents.notes.approvals')}</li>
            <li>{t('integrations.agents.notes.limitation')}</li>
          </ul>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function Snippet({ title, description, text, copyLabel, testId }: { title: string; description: string; text: string; copyLabel: string; testId: string }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <p className="text-[12px] text-muted-foreground">{description}</p>
      <pre tabIndex={0} className="overflow-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-[12px]" data-testid={testId}>
        <code>{text}</code>
      </pre>
      <div>
        <CopyButton text={text} label={copyLabel} />
      </div>
    </section>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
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
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
        <Icon data-icon="inline-start" />
        {label}
      </Button>
      <span role="status" className="sr-only">
        {copied ? t('integrations.agents.copied') : ''}
      </span>
    </>
  );
}
