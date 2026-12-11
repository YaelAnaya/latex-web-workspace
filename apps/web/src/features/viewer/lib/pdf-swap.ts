/**
 * Candidate PDF swap (FR-07, TRD §5): a new artifact replaces the visible
 * document only after PDF.js has opened it and fetched page 1. A failure
 * keeps the previous document and records the failed key so the UI can
 * show a notice (and not retry the same broken artifact in a loop).
 *
 * Pure state transitions; the caller owns loading and destroying documents.
 * Each transition returns the documents that are no longer referenced so
 * the caller can `destroy()` them.
 */

export interface LoadedDoc<D> {
  key: string;
  doc: D;
}

export interface SwapState<D> {
  current: LoadedDoc<D> | null;
  /** Key being loaded right now. */
  pendingKey: string | null;
  /** Last candidate that failed to load (cleared by a later success). */
  failedKey: string | null;
}

export interface SwapResult<D> {
  state: SwapState<D>;
  /** Documents the caller must destroy. */
  discard: D[];
}

export function initialSwapState<D>(): SwapState<D> {
  return { current: null, pendingKey: null, failedKey: null };
}

/** Should `key` be loaded? Not if it is already shown, already loading, or already known to be broken. */
export function needsLoad<D>(state: SwapState<D>, key: string | null, { retryFailed = false } = {}): boolean {
  if (!key) return false;
  if (state.current?.key === key || state.pendingKey === key) return false;
  return retryFailed || state.failedKey !== key;
}

export function beginCandidate<D>(state: SwapState<D>, key: string): SwapState<D> {
  return { ...state, pendingKey: key };
}

export function candidateLoaded<D>(state: SwapState<D>, key: string, doc: D): SwapResult<D> {
  // A newer candidate superseded this one: drop the late arrival.
  if (state.pendingKey !== key) return { state, discard: [doc] };
  const discard = state.current ? [state.current.doc] : [];
  return { state: { current: { key, doc }, pendingKey: null, failedKey: null }, discard };
}

export function candidateFailed<D>(state: SwapState<D>, key: string): SwapState<D> {
  if (state.pendingKey !== key) return state;
  // `current` is intentionally untouched: the last valid PDF stays visible.
  return { ...state, pendingKey: null, failedKey: key };
}

export function candidateAborted<D>(state: SwapState<D>, key: string): SwapState<D> {
  return state.pendingKey === key ? { ...state, pendingKey: null } : state;
}
