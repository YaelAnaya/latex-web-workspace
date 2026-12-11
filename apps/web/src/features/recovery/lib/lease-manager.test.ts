import { ApiError } from '@latexws/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lease } from '@/lib/api-contract';
import type { LeaseApi } from '../api';
import { LEASE_STATES, LeaseManager } from './lease-manager';

const lease = (generation: string, dirtyPaths: string[] = []): Lease => ({
  generation,
  expiresAt: '2026-12-10T00:00:30Z',
  heartbeatSeconds: 10,
  ttlSeconds: 30,
  dirtyPaths,
});
const conflict = (code: string) => new ApiError({ status: 409, code, detail: code, requestId: null, retryable: false });
const offline = () => new ApiError({ status: 0, code: 'NETWORK_ERROR', detail: 'offline', requestId: null, retryable: true });

describe('LeaseManager', () => {
  let api: { [K in keyof LeaseApi]: ReturnType<typeof vi.fn> } & LeaseApi;
  let dirty: string[];
  let manager: LeaseManager;

  beforeEach(() => {
    vi.useFakeTimers();
    dirty = [];
    api = {
      status: vi.fn(),
      acquire: vi.fn(async ({ dirtyPaths }: { dirtyPaths: string[] }) => lease('gen-1', dirtyPaths)),
      renew: vi.fn(async ({ generation, dirtyPaths }: { generation: string; dirtyPaths: string[] }) => lease(generation, dirtyPaths)),
      release: vi.fn(async () => undefined),
      releaseOnUnload: vi.fn(),
    } as never;
    manager = new LeaseManager({ api, getDirtyPaths: () => dirty, retryMs: 2000, heldRetries: 0 });
  });

  afterEach(() => vi.useRealTimers());

  it('acquires, renews every heartbeat with the dirty paths, and releases', async () => {
    await manager.start();
    expect(manager.getSnapshot()).toMatchObject({ state: LEASE_STATES.HELD, generation: 'gen-1' });
    expect(manager.generation).toBe('gen-1');
    dirty = ['main.tex'];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.renew).toHaveBeenCalledWith({ generation: 'gen-1', dirtyPaths: ['main.tex'] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.renew).toHaveBeenCalledTimes(2);
    await manager.stop();
    expect(api.release).toHaveBeenCalledWith('gen-1');
    expect(manager.getSnapshot().state).toBe(LEASE_STATES.IDLE);
  });

  it('renews immediately when the dirty set changes (and only then)', async () => {
    await manager.start();
    manager.dirtyPathsChanged();
    expect(api.renew).not.toHaveBeenCalled();
    dirty = ['a.tex'];
    manager.dirtyPathsChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.renew).toHaveBeenCalledWith({ generation: 'gen-1', dirtyPaths: ['a.tex'] });
  });

  it('LEASE_HELD → read-only (held elsewhere); takeover acquires with takeover=true', async () => {
    api.acquire.mockRejectedValueOnce(conflict('LEASE_HELD'));
    await manager.start();
    expect(manager.getSnapshot().state).toBe(LEASE_STATES.HELD_ELSEWHERE);
    expect(manager.generation).toBeNull();
    await manager.takeover();
    expect(api.acquire).toHaveBeenLastCalledWith({ takeover: true, dirtyPaths: [] });
    expect(manager.getSnapshot().state).toBe(LEASE_STATES.HELD);
  });

  it('LEASE_LOST on renew → lost (no more heartbeats)', async () => {
    await manager.start();
    api.renew.mockRejectedValueOnce(conflict('LEASE_LOST'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(manager.getSnapshot()).toMatchObject({ state: LEASE_STATES.LOST, generation: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.renew).toHaveBeenCalledTimes(1);
  });

  it('keeps the generation and retries while the network is down', async () => {
    await manager.start();
    api.renew.mockRejectedValueOnce(offline());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(manager.getSnapshot()).toMatchObject({ state: LEASE_STATES.HELD, offline: true, generation: 'gen-1' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(api.renew).toHaveBeenCalledTimes(2);
    expect(manager.getSnapshot().offline).toBe(false);
  });

  it('reacts to lease.changed events: another generation → lost; release elsewhere → re-acquire', async () => {
    api.acquire.mockRejectedValueOnce(conflict('LEASE_HELD'));
    await manager.start();
    manager.handleLeaseEvent({ change: 'released', active: false, generation: 'other' });
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getSnapshot().state).toBe(LEASE_STATES.HELD);
    manager.handleLeaseEvent({ change: 'updated', active: true, generation: 'gen-1' }); // our own echo
    expect(manager.getSnapshot().state).toBe(LEASE_STATES.HELD);
    manager.handleLeaseEvent({ change: 'taken_over', active: true, generation: 'gen-2' });
    expect(manager.getSnapshot().state).toBe(LEASE_STATES.LOST);
  });

  it('survives an immediate stop/start (StrictMode remount) without a second acquire', async () => {
    await manager.start();
    manager.stopSoon(300);
    await manager.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(api.acquire).toHaveBeenCalledTimes(1);
    expect(api.release).not.toHaveBeenCalled();
    manager.stopSoon(300);
    await vi.advanceTimersByTimeAsync(300);
    expect(api.release).toHaveBeenCalledWith('gen-1');
  });

  it('retries LEASE_HELD briefly after a reload (own release in flight), then polls while held elsewhere', async () => {
    const m = new LeaseManager({ api, getDirtyPaths: () => dirty, heldRetries: 2, heldRetryMs: 500, pollMs: 5000 });
    api.acquire.mockRejectedValueOnce(conflict('LEASE_HELD')).mockRejectedValueOnce(conflict('LEASE_HELD'));
    await m.start();
    expect(m.getSnapshot().state).toBe(LEASE_STATES.ACQUIRING); // no read-only flash yet
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.acquire).toHaveBeenCalledTimes(3);
    expect(m.getSnapshot().state).toBe(LEASE_STATES.HELD);

    const other = new LeaseManager({ api, getDirtyPaths: () => dirty, heldRetries: 0, pollMs: 5000 });
    api.acquire.mockRejectedValueOnce(conflict('LEASE_HELD'));
    api.status.mockResolvedValueOnce({ active: true, dirtyPaths: [] }).mockResolvedValueOnce({ active: false, dirtyPaths: [] });
    await other.start();
    expect(other.getSnapshot().state).toBe(LEASE_STATES.HELD_ELSEWHERE);
    await vi.advanceTimersByTimeAsync(5000);
    expect(other.getSnapshot().state).toBe(LEASE_STATES.HELD_ELSEWHERE);
    await vi.advanceTimersByTimeAsync(5000);
    expect(other.getSnapshot().state).toBe(LEASE_STATES.HELD);
  });

  it('releases with keepalive on page unload', async () => {
    await manager.start();
    manager.releaseOnUnload();
    expect(api.releaseOnUnload).toHaveBeenCalledWith('gen-1');
  });
});
