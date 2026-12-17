import { cn } from '@/lib/utils';
import { SERVER_STATES, type ServerState } from './use-server-status';

const COLOR: Record<ServerState, string> = {
  [SERVER_STATES.OK]: 'bg-success',
  [SERVER_STATES.DEGRADED]: 'bg-warning',
  [SERVER_STATES.OFFLINE]: 'bg-error',
  [SERVER_STATES.CHECKING]: 'bg-muted-foreground/50',
};

/** Square server status dot; always next to its text label (never colour alone). */
export function ServerDot({ state, className }: { state: ServerState; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0', COLOR[state], className)} />;
}
