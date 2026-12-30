/** The findings of a project as articles: what was read of each, what it says and what waits for a person. */
import type { Reference, ResearchFinding, ResearchSession } from '@/lib/api-contract';

export const isPending = (f: ResearchFinding) => f.status === 'pending';
export const isEvidence = (f: ResearchFinding) => f.kind === 'source' || f.kind === 'interpretation' || f.kind === 'hypothesis';

export interface ArticleRow {
  /** The reference. */
  id: string;
  citekey: string;
  ref: Reference | undefined;
  /** The review that counts: a dismissed one only when there is no other. */
  review: ResearchFinding | undefined;
  /** Every review and evidence, reviews first and then by dimension. */
  findings: ResearchFinding[];
  evidence: ResearchFinding[];
  dimensions: string[];
  pending: number;
}

export function articleRows(findings: readonly ResearchFinding[], references: readonly Reference[]): ArticleRow[] {
  const refs = new Map(references.map((r) => [r.id, r]));
  const by = new Map<string, ResearchFinding[]>();
  for (const f of findings) if (f.referenceId) by.set(f.referenceId, [...(by.get(f.referenceId) ?? []), f]);
  return [...by].map(([id, all]) => {
    const reviews = all.filter((f) => f.kind === 'review');
    const evidence = all.filter(isEvidence).sort((a, b) => a.dimension.localeCompare(b.dimension));
    const names = new Map<string, string>();
    for (const f of evidence) if (!names.has(f.dimension.toLowerCase())) names.set(f.dimension.toLowerCase(), f.dimension);
    return {
      id,
      citekey: refs.get(id)?.citekey ?? all[0]!.citekey ?? '',
      ref: refs.get(id),
      review: reviews.findLast((f) => f.status !== 'rejected') ?? reviews.at(-1),
      findings: [...reviews, ...evidence],
      evidence,
      dimensions: [...names.values()],
      pending: all.filter(isPending).length,
    };
  });
}

/** Why a gap cannot be accepted yet (ADR-0018), or null. The API checks it again. */
export function gapBlock(gap: ResearchFinding, all: readonly ResearchFinding[]): 'untested' | 'evidencePending' | null {
  if (!gap.counterSearch) return 'untested';
  if (gap.evidenceIds.length === 0) return 'evidencePending';
  return gap.evidenceIds.every((id) => all.find((f) => f.id === id)?.status === 'accepted') ? null : 'evidencePending';
}

/** The search that says what is being looked for: one still open, else the last. */
export const mainSession = (sessions: readonly ResearchSession[]) => sessions.find((s) => s.status === 'running' || s.status === 'paused') ?? sessions[0];
