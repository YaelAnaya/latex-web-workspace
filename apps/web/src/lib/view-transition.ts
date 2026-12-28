/**
 * Morphs between two states of a surface with the View Transitions API.
 *
 * Elements that keep a `view-transition-name` across an update morph (position and size) instead of
 * jumping; the rest crossfade. The browser composites it, so it stays smooth while React renders.
 * Updates run one after another: starting a transition while one plays would cut the first short.
 * Without the API (jsdom, older browsers) or with reduced motion, the update applies at once.
 */
import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';

type Doc = Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } };

let queue: Promise<unknown> = Promise.resolve();

const reduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Applies `update` (a React state change) as a morph, or at once. */
export function morph(update: () => void): void {
  const doc = document as Doc;
  if (typeof doc.startViewTransition !== 'function' || reduced()) {
    update();
    return;
  }
  queue = queue.then(() => doc.startViewTransition!(() => flushSync(update)).finished.catch(() => undefined));
}

/** `style` for a morphing element; `group` picks its animation (csstype does not know these properties yet). */
export const vtName = (name: string, group?: string): CSSProperties => ({ viewTransitionName: name, ...(group ? { viewTransitionClass: group } : {}) }) as CSSProperties;
