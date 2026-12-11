import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@latexws/api-client';
import { projectsQueryOptions } from './api';

const project = (id: string, lastOpenedAt: string) => ({ id, lastOpenedAt }) as never;

describe('projectsQueryOptions', () => {
  it('follows nextCursor until the list is complete and sorts recents first', async () => {
    const GET = vi
      .fn()
      .mockResolvedValueOnce({ data: { items: [project('a', '2026-01-01T00:00:00Z')], nextCursor: 'c1' } })
      .mockResolvedValueOnce({ data: { items: [project('b', '2026-03-01T00:00:00Z')], nextCursor: 'c2' } })
      .mockResolvedValueOnce({ data: { items: [project('c', '2026-02-01T00:00:00Z')], nextCursor: null } });
    const client = { typed: { GET } } as unknown as ApiClient;
    const queryClient = new QueryClient();
    const page = await queryClient.fetchQuery(projectsQueryOptions(client));
    expect(GET).toHaveBeenCalledTimes(3);
    expect(GET.mock.calls.map((call) => call[1].params.query.cursor)).toEqual([undefined, 'c1', 'c2']);
    const sorted = projectsQueryOptions(client).select!(page).map((p) => p.id);
    expect(sorted).toEqual(['b', 'c', 'a']);
  });
});
