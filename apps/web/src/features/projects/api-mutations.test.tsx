import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { useCreateEntry, useDeleteEntry, useRenameEntry } from './api';

/**
 * FR-01 / lease: browser tree mutations carry the editor lease generation so
 * the server can refuse them from a tab that does not hold the lease.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const entry = { name: 'x', path: 'figs/x', kind: 'dir', size: null, modifiedAt: '2026-01-01T00:00:00Z', textual: null };

afterEach(() => vi.restoreAllMocks());

describe('lease generation on tree mutations', () => {
  it('create (directory/asset) sends it as a form field when a lease is held', async () => {
    const fetchRaw = vi.spyOn(api, 'fetchRaw').mockImplementation(async () => new Response(JSON.stringify(entry), { status: 201 }));
    let generation: string | null = 'gen-1';
    const { result } = renderHook(() => useCreateEntry('p1', () => generation), { wrapper });
    await act(() => result.current.mutateAsync({ path: 'figs/x', kind: 'directory' }));
    let form = fetchRaw.mock.calls[0]![1]!.body as FormData;
    expect(form.get('generation')).toBe('gen-1');
    expect(form.get('kind')).toBe('directory');

    generation = null; // no lease (e.g. not acquired yet): nothing is sent
    await act(() => result.current.mutateAsync({ path: 'figs/a.png', kind: 'asset', file: new Blob(['x']) }));
    form = fetchRaw.mock.calls[1]![1]!.body as FormData;
    expect(form.has('generation')).toBe(false);
  });

  it('rename sends it in the body', async () => {
    vi.spyOn(api.typed, 'GET').mockResolvedValue({ data: { path: 'a.tex', kind: 'file', hash: 'h'.repeat(64), entryCount: 1 } } as never);
    const post = vi.spyOn(api.typed, 'POST').mockResolvedValue({ data: entry } as never);
    const { result } = renderHook(() => useRenameEntry('p1', () => 'gen-1'), { wrapper });
    await act(() => result.current.mutateAsync({ from: 'a.tex', to: 'b.tex' }));
    expect(post.mock.calls[0]![1]).toMatchObject({ body: { from: 'a.tex', to: 'b.tex', baseHash: 'h'.repeat(64), generation: 'gen-1' } });
  });

  it('delete sends it in the query', async () => {
    const del = vi.spyOn(api.typed, 'DELETE').mockResolvedValue({ data: undefined } as never);
    const { result } = renderHook(() => useDeleteEntry('p1', () => 'gen-1'), { wrapper });
    await act(() => result.current.mutateAsync({ path: 'chapters', expectedHash: 'm'.repeat(64) }));
    expect(del.mock.calls[0]![1]).toMatchObject({ params: { query: { path: 'chapters', expectedHash: 'm'.repeat(64), confirm: true, generation: 'gen-1' } } });
  });
});
