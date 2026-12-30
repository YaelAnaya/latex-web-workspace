import { useState } from 'react';

/** The parts of an article that are folded. They stay so from one article to the next, to compare the same part. */
export function useFolds() {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  return {
    closed,
    toggle: (id: string) => setClosed(new Set(closed.has(id) ? [...closed].filter((x) => x !== id) : [...closed, id])),
    set: (ids: readonly string[]) => setClosed(new Set(ids)),
  };
}
export type Folds = ReturnType<typeof useFolds>;
