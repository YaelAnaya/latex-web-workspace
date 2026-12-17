import { useEffect, useState } from 'react';

/**
 * True only once `active` has held for `ms`: loading UI for fast responses never flashes
 * (skeletons after 150 ms, "still working" hints after 300 ms).
 */
export function useDelayedFlag(active: boolean, ms: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setShown(true), ms);
    return () => {
      clearTimeout(t);
      setShown(false);
    };
  }, [active, ms]);
  return active && shown;
}
