import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { socketFactory } from '@/test/fake-socket';
import { CONNECTION_STATES, ProjectEventsManager, RESYNC_REASONS, type EventEnvelope } from './events';

const envelope = (seq: number, type: EventEnvelope['type'] = 'document.changed', epoch = 'e1'): EventEnvelope => ({
  schemaVersion: 1,
  epoch,
  seq,
  projectId: 'p',
  type,
  data: { path: 'main.tex', diskHash: `h${seq}`, origin: 'cli' },
});

describe('ProjectEventsManager', () => {
  let sockets: ReturnType<typeof socketFactory>;
  let manager: ProjectEventsManager;

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = socketFactory();
    manager = new ProjectEventsManager({ projectId: 'p', url: 'ws://test/events', socketFactory: sockets.factory, baseDelayMs: 100, maxDelayMs: 1000, random: () => 1, idleTimeoutMs: 60_000 });
  });

  afterEach(() => {
    manager.stop();
    vi.useRealTimers();
  });

  it('subscribes first, then resumes from (epoch, lastSeq) after a reconnect', () => {
    const received: number[] = [];
    manager.on(null, (e) => received.push(e.seq));
    manager.start();
    sockets.latest().open();
    expect(sockets.latest().last()).toEqual({ type: 'subscribe' });
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 4 });
    expect(manager.getSnapshot()).toMatchObject({ state: CONNECTION_STATES.OPEN, epoch: 'e1', lastSeq: 4 });

    sockets.latest().receive(envelope(5));
    sockets.latest().receive(envelope(5)); // duplicate is ignored
    sockets.latest().receive(envelope(6));
    expect(received).toEqual([5, 6]);

    sockets.latest().serverClose(1006);
    expect(manager.getSnapshot().state).toBe(CONNECTION_STATES.RECONNECTING);
    vi.advanceTimersByTime(100);
    expect(sockets.sockets).toHaveLength(2);
    sockets.latest().open();
    expect(sockets.latest().last()).toEqual({ type: 'resume', epoch: 'e1', lastSeq: 6 });
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 7 });
    sockets.latest().receive(envelope(7)); // replayed
    expect(received).toEqual([5, 6, 7]);
    expect(manager.getSnapshot().lastSeq).toBe(7);
  });

  it('backs off exponentially (capped) and resets after a successful subscription', () => {
    manager.start();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      const before = sockets.sockets.length;
      sockets.latest().serverClose(1006);
      let waited = 0;
      while (sockets.sockets.length === before) {
        vi.advanceTimersByTime(10);
        waited += 10;
      }
      delays.push(waited);
    }
    expect(delays).toEqual([100, 200, 400, 800, 1000, 1000]);
    sockets.latest().open();
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 0 });
    expect(manager.getSnapshot().attempt).toBe(0);
  });

  it('signals resync on resync_required, epoch change (backend restart) and sequence gaps', () => {
    const reasons: string[] = [];
    manager.onResync((reason) => reasons.push(reason));
    manager.start();
    sockets.latest().open();
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 1 });
    sockets.latest().receive(envelope(2));
    sockets.latest().receive(envelope(5)); // gap 3..4
    expect(reasons).toEqual([RESYNC_REASONS.GAP]);

    sockets.latest().serverClose(1012);
    vi.advanceTimersByTime(100);
    sockets.latest().open();
    sockets.latest().receive({ type: 'resync_required', epoch: 'e1', seq: 9 });
    expect(reasons.at(-1)).toBe(RESYNC_REASONS.SERVER);
    expect(manager.getSnapshot().lastSeq).toBe(9);

    sockets.latest().serverClose(1006);
    vi.advanceTimersByTime(100);
    sockets.latest().open();
    sockets.latest().receive({ type: 'subscribed', epoch: 'e2', seq: 0 }); // server restarted
    expect(reasons.at(-1)).toBe(RESYNC_REASONS.EPOCH);
    expect(manager.getSnapshot().epoch).toBe('e2');
  });

  it('filters handlers by type', () => {
    const builds: string[] = [];
    manager.on(['build.status', 'artifact.ready'], (e) => builds.push(e.type));
    manager.start();
    sockets.latest().open();
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 0 });
    sockets.latest().receive(envelope(1, 'document.changed'));
    sockets.latest().receive(envelope(2, 'build.status'));
    sockets.latest().receive(envelope(3, 'artifact.ready'));
    expect(builds).toEqual(['build.status', 'artifact.ready']);
  });

  it('stops reconnecting after 4401/4403/4404 and restarts with subscribe after 4400', () => {
    manager.start();
    sockets.latest().open();
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 3 });
    sockets.latest().serverClose(4400);
    vi.advanceTimersByTime(100);
    sockets.latest().open();
    expect(sockets.latest().last()).toEqual({ type: 'subscribe' });

    sockets.latest().serverClose(4403);
    vi.advanceTimersByTime(60_000);
    expect(manager.getSnapshot()).toMatchObject({ state: CONNECTION_STATES.CLOSED, closeCode: 4403 });
    expect(sockets.sockets).toHaveLength(2);
  });

  it('reconnects when the connection goes silent (no heartbeat)', () => {
    const silent = new ProjectEventsManager({ projectId: 'p', url: 'ws://x', socketFactory: sockets.factory, baseDelayMs: 100, random: () => 1, idleTimeoutMs: 1000 });
    silent.start();
    sockets.latest().open();
    sockets.latest().receive({ type: 'subscribed', epoch: 'e1', seq: 0 });
    vi.advanceTimersByTime(900);
    sockets.latest().receive({ type: 'heartbeat', epoch: 'e1', seq: 0 });
    vi.advanceTimersByTime(900);
    expect(sockets.sockets).toHaveLength(1);
    vi.advanceTimersByTime(200 + 100);
    expect(sockets.sockets).toHaveLength(2);
    silent.stop();
  });
});
