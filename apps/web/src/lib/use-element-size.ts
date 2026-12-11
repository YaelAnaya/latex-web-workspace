import { useSyncExternalStore } from 'react';

export interface ElementSize {
  width: number;
  height: number;
}

const ZERO: ElementSize = { width: 0, height: 0 };

/**
 * Observes an element's content-box size with ResizeObserver, exposed via
 * useSyncExternalStore (no effect-driven state sync).
 */
export function useElementSize(ref: React.RefObject<HTMLElement | null>): ElementSize {
  // Snapshot must be referentially stable between changes.
  const cache = useSizeCache(ref);
  return useSyncExternalStore(cache.subscribe, cache.get, () => ZERO);
}

interface SizeCache {
  subscribe: (onChange: () => void) => () => void;
  get: () => ElementSize;
}

const caches = new WeakMap<React.RefObject<HTMLElement | null>, SizeCache>();

function useSizeCache(ref: React.RefObject<HTMLElement | null>): SizeCache {
  let cache = caches.get(ref);
  if (!cache) {
    let size = ZERO;
    cache = {
      get: () => size,
      subscribe: (onChange) => {
        const el = ref.current;
        if (!el || typeof ResizeObserver === 'undefined') return () => {};
        const measure = (width: number, height: number) => {
          if (width !== size.width || height !== size.height) {
            size = { width, height };
            onChange();
          }
        };
        measure(el.clientWidth, el.clientHeight);
        const observer = new ResizeObserver(([entry]) => {
          if (entry) measure(entry.contentRect.width, entry.contentRect.height);
        });
        observer.observe(el);
        return () => observer.disconnect();
      },
    };
    caches.set(ref, cache);
  }
  return cache;
}
