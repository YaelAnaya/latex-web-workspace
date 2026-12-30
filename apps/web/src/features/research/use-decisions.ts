import { useState } from 'react';
import type { ResearchFinding } from '@/lib/api-contract';
import { useDecideFindings, type Decision } from './findings-api';

type Status = ResearchFinding['status'];

/** Deciding and taking back the last decision. Nothing asks for confirmation because it can be undone. */
export function useDecisions(projectId: string) {
  const mutation = useDecideFindings(projectId);
  const [last, setLast] = useState<{ status: Status; count: number; before: Decision[] } | null>(null);
  return {
    last,
    error: mutation.error,
    decide: (findings: readonly ResearchFinding[], status: Status) => {
      if (findings.length === 0) return;
      setLast({ status, count: findings.length, before: findings.map((f) => ({ id: f.id, status: f.status })) });
      mutation.mutate(findings.map((f) => ({ id: f.id, status })));
    },
    undo: () => {
      if (last) mutation.mutate(last.before);
      setLast(null);
    },
  };
}
export type Decisions = ReturnType<typeof useDecisions>;
