import { useTranslation } from 'react-i18next';
import { Snippet } from '@/features/integrations/components/Snippet';
import { shellQuote } from '@/features/integrations/lib/mcp-command';

/** Registers the research server in Claude Code, pointing it at this instance. */
export function ConnectResearch() {
  const { t } = useTranslation();
  const command = `claude mcp add pliego-research -- pliego-research-mcp --allow-propose --base-url ${shellQuote(window.location.origin)}`;
  return <Snippet title={t('views.config.research.command')} description={t('views.config.research.commandHelp')} text={command} copyLabel={t('views.config.research.copy')} testId="research-command" />;
}
