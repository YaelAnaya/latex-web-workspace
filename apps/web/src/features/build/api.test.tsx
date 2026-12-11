import { ApiError } from '@latexws/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import type { Build } from '@/lib/api-contract';
import { buildIdempotencyKeys, buildIntent, useStartBuild } from './api';

const PROJECT = '11111111-1111-4111-8111-111111111111';

const built: Build = {
  id: 'b1',
  projectId: PROJECT,
  rootTex: 'main.tex',
  engine: 'pdflatex',
  status: 'queued',
  trigger: 'manual',
  sourceLabel: 'saved',
  createdAt: '2026-12-10T00:00:00Z',
  logTruncated: false,
  coalesced: false,
};

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

type PostArgs = [string, { params: { header: { 'Idempotency-Key': string } } }];

afterEach(() => vi.restoreAllMocks());

describe('useStartBuild idempotency', () => {
  it('retries a network failure once with the same Idempotency-Key', async () => {
    const post = vi
      .spyOn(api.typed, 'POST')
      .mockRejectedValueOnce(new ApiError({ code: 'NETWORK_ERROR', status: 0, detail: 'offline', requestId: null, retryable: true }))
      .mockResolvedValueOnce({ data: built, response: new Response() } as never);
    const { result } = renderHook(() => useStartBuild(PROJECT), { wrapper });
    const request = { savedOnly: false };
    const key = buildIdempotencyKeys.keyFor(buildIntent(PROJECT, request));
    act(() => result.current.mutate({ ...request, idempotencyKey: key }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const calls = post.mock.calls as unknown as PostArgs[];
    expect(calls).toHaveLength(2);
    expect(calls[0]![1].params.header['Idempotency-Key']).toBe(key);
    expect(calls[1]![1].params.header['Idempotency-Key']).toBe(key);
    // Settled: the next click is a new intent with a new key.
    expect(buildIdempotencyKeys.keyFor(buildIntent(PROJECT, request))).not.toBe(key);
  });

  it('keeps the key for a manual retry when the outcome stayed unknown', async () => {
    const offline = new ApiError({ code: 'NETWORK_ERROR', status: 0, detail: 'offline', requestId: null, retryable: true });
    vi.spyOn(api.typed, 'POST').mockRejectedValue(offline);
    const { result } = renderHook(() => useStartBuild(PROJECT), { wrapper });
    const request = { savedOnly: true };
    const key = buildIdempotencyKeys.keyFor(buildIntent(PROJECT, request));
    act(() => result.current.mutate({ ...request, idempotencyKey: key }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(buildIdempotencyKeys.keyFor(buildIntent(PROJECT, request))).toBe(key);
  });

  it('does not retry definitive errors (409 PROJECT_NOT_TRUSTED) and drops the key', async () => {
    const post = vi
      .spyOn(api.typed, 'POST')
      .mockRejectedValue(new ApiError({ code: 'PROJECT_NOT_TRUSTED', status: 409, detail: 'untrusted', requestId: null, retryable: false }));
    const { result } = renderHook(() => useStartBuild(PROJECT), { wrapper });
    const request = { savedOnly: false, engine: 'xelatex' as const };
    const key = buildIdempotencyKeys.keyFor(buildIntent(PROJECT, request));
    act(() => result.current.mutate({ ...request, idempotencyKey: key }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(post).toHaveBeenCalledTimes(1);
    expect(buildIdempotencyKeys.keyFor(buildIntent(PROJECT, request))).not.toBe(key);
  });
});
