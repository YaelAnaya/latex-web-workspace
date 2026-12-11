import { useTranslation } from 'react-i18next';
import type { ClientKind } from '@/lib/api-contract';

/**
 * "Agent (MCP) · claude", "CLI", "Web": the self-declared client kind plus its optional
 * label. Audit/UX only, never a security identity. Null when the API sent neither.
 */
export function useFormatClient() {
  const { t } = useTranslation();
  return (kind: ClientKind | null | undefined, label: string | null | undefined): string | null => {
    const kindName = kind ? t(`integrations.client.kind.${kind}`) : null;
    const name = label?.trim() || null;
    if (kindName && name && name.toLowerCase() !== kindName.toLowerCase() && name.toLowerCase() !== kind) return `${kindName} · ${name}`;
    return kindName ?? name;
  };
}
