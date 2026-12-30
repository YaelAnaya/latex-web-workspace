import { useRef, type MouseEvent } from 'react';
import type { ResearchFinding } from '@/lib/api-contract';
import { isPending } from './lib/articles';
import type { Decisions } from './use-decisions';

export type Decide = (finding: ResearchFinding, status: ResearchFinding['status'], event: MouseEvent) => void;

/**
 * Decides and moves the focus to the next finding of the pane that waits, so that the keyboard goes
 * on from there. A pointer does not scroll the list under it.
 */
export function useDecideInPlace(decisions: Decisions, findings: readonly ResearchFinding[]) {
  const pane = useRef<HTMLDivElement>(null);
  const focus = (id: string, event: MouseEvent) => {
    const preventScroll = event.detail > 0;
    requestAnimationFrame(() => pane.current?.querySelector<HTMLElement>(`[data-finding="${id}"]`)?.focus({ preventScroll }));
  };
  const decide: Decide = (finding, status, event) => {
    decisions.decide([finding], status);
    const at = findings.findIndex((f) => f.id === finding.id);
    const next = status === 'pending' ? undefined : [...findings.slice(at + 1), ...findings.slice(0, at)].find(isPending);
    focus((next ?? finding).id, event);
  };
  return { pane, decide };
}
