import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectEventsManager, setEventsManagerFactory } from '@/features/editor-shell/lib/events';
import { socketFactory } from '@/test/fake-socket';
import { useProposalsBadge } from './api';
import { mockProposalApi, PROJECT, proposal, summary, type ApiState } from './test-fixtures';

const changed = (seq: number) => ({
  schemaVersion: 1,
  epoch: 'e1',
  seq,
  projectId: PROJECT,
  type: 'proposal.changed',
  data: { id: 'prop-1', status: 'pending', path: 'main.tex' },
});

describe('useProposalsBadge', () => {
  let sockets: ReturnType<typeof socketFactory>;
  let state: ApiState;

  beforeEach(() => {
    sockets = socketFactory();
    setEventsManagerFactory((projectId) => new ProjectEventsManager({ projectId, url: 'ws://test/events', socketFactory: sockets.factory }));
    state = { list: [summary()], detail: proposal(), diskHash: '', activity: [] };
    mockProposalApi(state);
  });

  afterEach(() => {
    setEventsManagerFactory();
    vi.restoreAllMocks();
  });

  function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }

  it('counts pending proposals and refetches on proposal.changed', async () => {
    const { result } = renderHook(() => useProposalsBadge(PROJECT), { wrapper });
    await waitFor(() => expect(result.current).toBe(1));

    act(() => {
      sockets.latest().open();
      sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 0 });
    });
    state.list = [summary(), summary({ id: 'prop-2', path: 'refs.bib' })];
    act(() => sockets.latest().receive(changed(1)));
    await waitFor(() => expect(result.current).toBe(2));

    // The agent's proposal was decided elsewhere: the badge drops.
    state.list = [summary({ id: 'prop-2', path: 'refs.bib' })].map((p) => ({ ...p, status: 'approved' as const }));
    act(() => sockets.latest().receive(changed(2)));
    await waitFor(() => expect(result.current).toBe(0));
  });

  it('refetches everything after a resync (missed events)', async () => {
    const { result } = renderHook(() => useProposalsBadge(PROJECT), { wrapper });
    await waitFor(() => expect(result.current).toBe(1));
    act(() => {
      sockets.latest().open();
      sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 0 });
    });
    state.list = [];
    act(() => sockets.latest().receive({ type: 'resync_required', epoch: 'e1', seq: 9 }));
    await waitFor(() => expect(result.current).toBe(0));
  });
});
