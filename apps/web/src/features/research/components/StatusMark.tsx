import { CheckIcon, CircleDashedIcon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ResearchFinding } from '@/lib/api-contract';
import { cn } from '@/lib/utils';

type Status = ResearchFinding['status'];
const ICON = { pending: CircleDashedIcon, accepted: CheckIcon, rejected: XIcon } as const;
const TONE: Record<Status, string> = { pending: 'text-warning', accepted: 'text-success', rejected: 'text-muted-foreground' };

/** Whether a person checked it: icon, word and colour. `compact` leaves the word to screen readers and the tooltip. */
export function StatusMark({ status, compact }: { status: Status; compact?: boolean }) {
  const { t } = useTranslation();
  const Icon = ICON[status];
  const label = t(`research.mark.${status}`);
  return (
    <span className={cn('relative inline-flex items-center gap-1.5 align-middle whitespace-nowrap', TONE[status])} title={compact ? label : undefined}>
      <Icon aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
      <span className={cn(compact && 'sr-only')}>{label}</span>
    </span>
  );
}

/** How many wait for a person; nothing when none does. */
export function PendingCount({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <span className="relative shrink-0 text-[12px] text-warning tabular-nums" title={t('research.pending', { count })}>
      <span aria-hidden>{count}</span>
      <span className="sr-only">{t('research.pending', { count })}</span>
    </span>
  );
}
