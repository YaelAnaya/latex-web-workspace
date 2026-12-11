import type { Proposal, ProposalSummary } from '@/lib/api-contract';

/** Proposal lifecycle (docs/CLI_MCP.md §3 "Patch process"). */
export const PROPOSAL_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
  APPLYING: 'applying',
  APPLIED: 'applied',
  CONFLICT: 'conflict',
  INTERRUPTED: 'interrupted',
} as const;
export type ProposalStatus = (typeof PROPOSAL_STATUS)[keyof typeof PROPOSAL_STATUS];

/** `GET P/proposals` filter value for "everything". */
export const ALL_PROPOSALS = 'all';

type StatusInput = Pick<ProposalSummary, 'status' | 'expiresAt'>;

/**
 * Status as the reviewer should see it: the server only flips `pending`/`approved`
 * to `expired` when it sweeps, so a passed deadline is shown as expired right away
 * (and the actions are disabled) instead of waiting for the next event.
 */
export function effectiveStatus(proposal: StatusInput, now: number): ProposalStatus {
  const deadline = Date.parse(proposal.expiresAt);
  const open = proposal.status === PROPOSAL_STATUS.PENDING || proposal.status === PROPOSAL_STATUS.APPROVED;
  if (open && !Number.isNaN(deadline) && deadline <= now) return PROPOSAL_STATUS.EXPIRED;
  return proposal.status;
}

/** Approve/Reject are only available while a decision is still open. */
export function canDecide(proposal: StatusInput, now: number): boolean {
  return effectiveStatus(proposal, now) === PROPOSAL_STATUS.PENDING;
}

/** Statuses that show an expiry countdown (approval window or apply window). */
export function hasDeadline(status: ProposalStatus): boolean {
  return status === PROPOSAL_STATUS.PENDING || status === PROPOSAL_STATUS.APPROVED;
}

/** Milliseconds left (never negative). */
export function remainingMs(expiresAt: string, now: number): number {
  const deadline = Date.parse(expiresAt);
  return Number.isNaN(deadline) ? 0 : Math.max(0, deadline - now);
}

/** `m:ss` (or `h:mm:ss`) countdown. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}

export const PROPOSAL_WARNING = {
  /** The open buffer has unsaved changes: the agent never overwrites it. */
  DIRTY: 'dirty',
  /** The open buffer is based on a different disk version than the proposal. */
  BUFFER_BASE_DIFFERS: 'bufferBaseDiffers',
  /** The file on disk no longer matches the proposal's base hash. */
  DISK_DIFFERS: 'diskDiffers',
} as const;
export type ProposalWarning = (typeof PROPOSAL_WARNING)[keyof typeof PROPOSAL_WARNING];

export interface BufferInfo {
  dirty: boolean;
  /** Disk hash the buffer is based on; null when unknown. */
  baseHash: string | null;
}

export interface WarningInput {
  proposalBaseHash: string;
  /** Null when the file is not open in the editor. */
  buffer: BufferInfo | null;
  /** Current hash of the file on disk (null while unknown). */
  diskHash: string | null;
}

/** Reasons why applying this proposal would conflict or be blocked. */
export function proposalWarnings({ proposalBaseHash, buffer, diskHash }: WarningInput): ProposalWarning[] {
  const warnings: ProposalWarning[] = [];
  if (buffer?.dirty) warnings.push(PROPOSAL_WARNING.DIRTY);
  if (buffer && buffer.baseHash !== null && buffer.baseHash !== proposalBaseHash) warnings.push(PROPOSAL_WARNING.BUFFER_BASE_DIFFERS);
  if (diskHash !== null && diskHash !== proposalBaseHash) warnings.push(PROPOSAL_WARNING.DISK_DIFFERS);
  return warnings;
}

/** Raw label of whoever proposed, falling back to the kind ("mcp") when no label was sent (tooltips). */
export function proposerName(proposal: Pick<Proposal, 'proposerLabel' | 'proposerKind'>): string {
  return proposal.proposerLabel ?? proposal.proposerKind ?? '';
}
