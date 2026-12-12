import { vi } from 'vitest';
import { ApiError } from '@latexws/api-client';
import { api } from '@/lib/api';
import type { Proposal, ProposalSummary } from '@/lib/api-contract';

export const PROJECT = '11111111-1111-4111-8111-111111111111';
export const BASE_HASH = 'a'.repeat(64);
export const DIGEST = 'd'.repeat(64);

export const DIFF = ['--- a/main.tex', '+++ b/main.tex', '@@ -1,3 +1,3 @@', ' \\begin{document}', '-Hello', '+Hello, world', ' \\end{document}', ''].join('\n');

export const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

export function proposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'prop-1',
    projectId: PROJECT,
    path: 'main.tex',
    baseHash: BASE_HASH,
    digest: DIGEST,
    status: 'pending',
    proposerKind: 'mcp',
    proposerLabel: 'thesis-agent',
    additions: 1,
    deletions: 1,
    createdAt: minutesFromNow(-1),
    expiresAt: minutesFromNow(14),
    approvedByKind: null,
    approvedByLabel: null,
    approvedAt: null,
    appliedAt: null,
    resultHash: null,
    unifiedDiff: DIFF,
    ...overrides,
  };
}

export function summary(overrides: Partial<Proposal> = {}): ProposalSummary {
  const { unifiedDiff: _diff, ...rest } = proposal(overrides);
  return rest;
}

export interface ApiState {
  list: ProposalSummary[];
  detail: Proposal;
  diskHash: string;
  activity: unknown[];
}

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

/** Routes `api.typed` calls used by the proposals UI to an in-memory server. */
interface PageQuery {
  status?: string[];
  cursor?: string;
  limit?: number;
}

/** Offset-as-cursor paging like the real endpoints: `limit` rows from `cursor`, `nextCursor` while rows remain. */
function pageOf<T>(rows: readonly T[], query: PageQuery | undefined) {
  const limit = query?.limit ?? 50;
  const start = query?.cursor ? Number(query.cursor) : 0;
  const end = start + limit;
  return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
}

export function mockProposalApi(state: ApiState) {
  const get = vi.spyOn(api.typed, 'GET').mockImplementation(((url: string, init?: { params?: { query?: PageQuery } }) => {
    switch (url) {
      case '/api/v1/projects/{projectId}/proposals': {
        const status = init?.params?.query?.status?.[0];
        return Promise.resolve(ok(pageOf(state.list.filter((p) => !status || p.status === status), init?.params?.query)));
      }
      case '/api/v1/projects/{projectId}/proposals/{proposalId}':
        return Promise.resolve(ok(state.detail));
      case '/api/v1/projects/{projectId}/files/manifest':
        return Promise.resolve(ok({ path: state.detail.path, kind: 'file', hash: state.diskHash, entryCount: 1 }));
      case '/api/v1/projects/{projectId}/activity':
        return Promise.resolve(ok(pageOf(state.activity, init?.params?.query)));
      default:
        return Promise.reject(new Error(`unexpected GET ${url}`));
    }
  }) as never);
  const post = vi.spyOn(api.typed, 'POST');
  return { get, post };
}

export const problem = (code: string, status: number, detail = code) => new ApiError({ code, status, detail, requestId: null, retryable: false });

/** `spy.mock.calls` typed as `[url, init]` tuples (the spies are installed with loose types). */
export const callsOf = (spy: { mock: { calls: unknown[] } }) => spy.mock.calls as unknown as [string, ...unknown[]][];
