import { useState } from 'react';

/**
 * Toast visibility for a failing resource: open while `errorKey` is set (e.g. the query's
 * errorUpdatedAt), closed once dismissed for that error; a new error opens it again.
 */
export function useStaleNotice(errorKey: number | string | null) {
  const [dismissed, setDismissed] = useState<number | string | null>(null);
  return {
    failing: errorKey !== null,
    open: errorKey !== null && dismissed !== errorKey,
    dismiss: () => setDismissed(errorKey),
    reopen: () => setDismissed(null),
  };
}
