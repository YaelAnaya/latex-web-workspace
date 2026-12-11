import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { PROPOSAL_STATUS, type ProposalStatus } from '../lib/proposals';

const TONE: Record<ProposalStatus, string> = {
  [PROPOSAL_STATUS.PENDING]: 'border-warning text-warning',
  [PROPOSAL_STATUS.APPROVED]: 'border-primary text-primary',
  [PROPOSAL_STATUS.APPLYING]: 'border-primary text-primary',
  [PROPOSAL_STATUS.APPLIED]: 'border-success text-success',
  [PROPOSAL_STATUS.REJECTED]: 'text-muted-foreground',
  [PROPOSAL_STATUS.EXPIRED]: 'text-muted-foreground',
  [PROPOSAL_STATUS.CONFLICT]: 'border-error text-error',
  [PROPOSAL_STATUS.INTERRUPTED]: 'border-error text-error',
};

/** Status as text (never colour alone). */
export function ProposalStatusBadge({ status, className }: { status: ProposalStatus; className?: string }) {
  const { t } = useTranslation();
  return (
    <Badge variant="outline" data-status={status} className={cn('h-5 px-1.5 text-[11px]', TONE[status], className)}>
      {t(`integrations.proposals.status.${status}`)}
    </Badge>
  );
}
