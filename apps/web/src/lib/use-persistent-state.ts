import { useCallback, useState } from 'react';
import { safeLocalStorage } from './storage';

const PREFIX = 'latexws.view.';

function read<T>(key: string, initial: T): T {
  try {
    const stored = safeLocalStorage.getItem(PREFIX + key);
    return typeof stored === 'string' ? (JSON.parse(stored) as T) : initial;
  } catch {
    return initial;
  }
}

/** State of the look of a view (pane sizes, column widths) that this browser remembers. */
export function usePersistentState<T>(key: string, initial: T): [T, (next: T) => void] {
  const [value, setValue] = useState(() => read(key, initial));
  const set = useCallback(
    (next: T) => {
      setValue(next);
      void safeLocalStorage.setItem(PREFIX + key, JSON.stringify(next));
    },
    [key],
  );
  return [value, set];
}
