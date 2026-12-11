import { describe, expect, it, vi } from 'vitest';
import type { LogChunk } from '@/lib/api-contract';
import { applyChunk, initialLogState, LogFollower } from './log-follow';

const chunk = (patch: Partial<LogChunk> & Pick<LogChunk, 'offset' | 'nextOffset' | 'text'>): LogChunk => ({
  buildId: 'b1',
  size: patch.nextOffset,
  eof: false,
  truncated: false,
  ...patch,
});

describe('applyChunk (offset reducer)', () => {
  it('appends contiguous chunks and tracks the byte offset', () => {
    let state = initialLogState('b1');
    state = applyChunk(state, chunk({ offset: 0, nextOffset: 6, text: 'hello\n', size: 20 }));
    state = applyChunk(state, chunk({ offset: 6, nextOffset: 12, text: 'world\n', size: 20 }));
    expect(state.text).toBe('hello\nworld\n');
    expect(state.nextOffset).toBe(12);
    expect(state.size).toBe(20);
    expect(state.loaded).toBe(true);
  });

  it('ignores duplicates and out-of-order chunks (poll and event racing)', () => {
    let state = applyChunk(initialLogState('b1'), chunk({ offset: 0, nextOffset: 6, text: 'hello\n' }));
    const again = applyChunk(state, chunk({ offset: 0, nextOffset: 6, text: 'hello\n' }));
    expect(again).toBe(state);
    const ahead = applyChunk(state, chunk({ offset: 12, nextOffset: 18, text: 'later\n' }));
    expect(ahead).toBe(state);
    state = applyChunk(state, chunk({ offset: 6, nextOffset: 6, text: '' }));
    expect(state.text).toBe('hello\n');
  });

  it('ignores chunks of another build', () => {
    const state = initialLogState('b1');
    expect(applyChunk(state, { ...chunk({ offset: 0, nextOffset: 3, text: 'abc' }), buildId: 'b2' })).toBe(state);
  });

  it('keeps the truncation flag once set and records eof', () => {
    let state = applyChunk(initialLogState('b1'), chunk({ offset: 0, nextOffset: 4, text: 'abcd', truncated: true }));
    state = applyChunk(state, chunk({ offset: 4, nextOffset: 4, text: '', eof: true, truncated: false }));
    expect(state.truncated).toBe(true);
    expect(state.eof).toBe(true);
  });

  it('handles multi-byte text: offsets are bytes, not string length', () => {
    // "é" is 2 bytes in UTF-8; the server never splits it and reports byte offsets.
    const state = applyChunk(initialLogState('b1'), chunk({ offset: 0, nextOffset: 3, text: 'é\n' }));
    const next = applyChunk(state, chunk({ offset: 3, nextOffset: 5, text: 'ok' }));
    expect(next.text).toBe('é\nok');
  });
});

describe('LogFollower', () => {
  it('drains until it catches up with the reported size, then waits for the next poke', async () => {
    const server = [
      chunk({ offset: 0, nextOffset: 4, text: 'aaaa', size: 8 }),
      chunk({ offset: 4, nextOffset: 8, text: 'bbbb', size: 8 }),
    ];
    const fetchChunk = vi.fn(async (_id: string, offset: number) => server.find((c) => c.offset === offset)!);
    const follower = new LogFollower('b1', fetchChunk);
    await follower.poke();
    expect(fetchChunk).toHaveBeenCalledTimes(2);
    expect(follower.getSnapshot().text).toBe('aaaabbbb');

    server.push(chunk({ offset: 8, nextOffset: 10, text: 'cc', size: 10, eof: true }));
    await follower.poke();
    expect(follower.getSnapshot()).toMatchObject({ text: 'aaaabbbbcc', eof: true });
    await follower.poke(); // eof: no more requests
    expect(fetchChunk).toHaveBeenCalledTimes(3);
  });

  it('requests from the last offset (no re-download) and coalesces concurrent pokes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const offsets: number[] = [];
    const fetchChunk = vi.fn(async (_id: string, offset: number) => {
      offsets.push(offset);
      if (offset === 0) {
        await gate;
        return chunk({ offset: 0, nextOffset: 2, text: 'ab', size: 2 });
      }
      return chunk({ offset, nextOffset: offset, text: '', size: offset });
    });
    const follower = new LogFollower('b1', fetchChunk);
    const first = follower.poke();
    const second = follower.poke(); // coalesced into a follow-up pass
    release();
    await Promise.all([first, second]);
    expect(offsets).toEqual([0, 2]);
    expect(follower.getSnapshot().text).toBe('ab');
  });

  it('records errors without losing text, and stop() aborts the request in flight', async () => {
    const fetchChunk = vi.fn(async () => {
      throw new Error('boom');
    });
    const follower = new LogFollower('b1', fetchChunk);
    await follower.poke();
    expect(follower.getSnapshot().error).toBeInstanceOf(Error);

    let seen: AbortSignal | null = null;
    const slow = new LogFollower('b2', (_id, _offset, signal) => {
      seen = signal;
      return new Promise<LogChunk>(() => {});
    });
    void slow.poke();
    slow.stop();
    expect(seen!.aborted).toBe(true);
    slow.start();
  });

  it('notifies subscribers on change', async () => {
    const follower = new LogFollower('b1', async () => chunk({ offset: 0, nextOffset: 1, text: 'x', size: 1 }));
    const listener = vi.fn();
    follower.subscribe(listener);
    await follower.poke();
    expect(listener).toHaveBeenCalled();
  });
});
