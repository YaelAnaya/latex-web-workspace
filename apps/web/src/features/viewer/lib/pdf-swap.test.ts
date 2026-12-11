import { describe, expect, it } from 'vitest';
import { beginCandidate, candidateAborted, candidateFailed, candidateLoaded, initialSwapState, needsLoad } from './pdf-swap';

interface FakeDoc {
  name: string;
}
const A: FakeDoc = { name: 'A' };
const B: FakeDoc = { name: 'B' };
const C: FakeDoc = { name: 'C' };

describe('candidate PDF swap', () => {
  it('shows the first PDF once it loads', () => {
    let state = beginCandidate(initialSwapState<FakeDoc>(), 'a');
    expect(state.current).toBeNull();
    const result = candidateLoaded(state, 'a', A);
    state = result.state;
    expect(state.current).toEqual({ key: 'a', doc: A });
    expect(result.discard).toEqual([]);
  });

  it('replaces the visible PDF only after the candidate loaded, discarding the old one', () => {
    let state = candidateLoaded(beginCandidate(initialSwapState<FakeDoc>(), 'a'), 'a', A).state;
    state = beginCandidate(state, 'b');
    expect(state.current?.doc).toBe(A); // still visible while B loads
    const result = candidateLoaded(state, 'b', B);
    expect(result.state.current?.doc).toBe(B);
    expect(result.discard).toEqual([A]);
  });

  it('a failed candidate keeps the previous PDF and is not retried automatically', () => {
    let state = candidateLoaded(beginCandidate(initialSwapState<FakeDoc>(), 'a'), 'a', A).state;
    state = candidateFailed(beginCandidate(state, 'b'), 'b');
    expect(state.current?.doc).toBe(A);
    expect(state.failedKey).toBe('b');
    expect(state.pendingKey).toBeNull();
    expect(needsLoad(state, 'b')).toBe(false);
    expect(needsLoad(state, 'b', { retryFailed: true })).toBe(true);
    // A later valid artifact clears the failure.
    const next = candidateLoaded(beginCandidate(state, 'c'), 'c', C).state;
    expect(next).toMatchObject({ current: { key: 'c', doc: C }, failedKey: null });
  });

  it('drops a late arrival superseded by a newer candidate', () => {
    let state = beginCandidate(initialSwapState<FakeDoc>(), 'a');
    state = beginCandidate(state, 'b');
    const late = candidateLoaded(state, 'a', A);
    expect(late.state).toBe(state);
    expect(late.discard).toEqual([A]);
    // ...and a stale failure does not mark the newer one as failed.
    expect(candidateFailed(state, 'a')).toBe(state);
  });

  it('does not reload what is shown or already loading', () => {
    const shown = candidateLoaded(beginCandidate(initialSwapState<FakeDoc>(), 'a'), 'a', A).state;
    expect(needsLoad(shown, 'a')).toBe(false);
    expect(needsLoad(beginCandidate(shown, 'b'), 'b')).toBe(false);
    expect(needsLoad(shown, null)).toBe(false);
    expect(candidateAborted(beginCandidate(shown, 'b'), 'b').pendingKey).toBeNull();
  });
});
