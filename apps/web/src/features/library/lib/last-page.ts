/** The page each PDF was left on: a convenience of this browser, not part of the library. */
const KEY = 'pliego:last-page';
const MAX = 200;

function read(): [string, number][] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((e): e is [string, number] => Array.isArray(e) && typeof e[0] === 'string' && Number.isInteger(e[1])) : [];
  } catch {
    return [];
  }
}

export const lastPage = (referenceId: string): number => read().find(([id]) => id === referenceId)?.[1] ?? 1;

/** The most recent first; the oldest ones are forgotten. */
export function rememberPage(referenceId: string, page: number): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([[referenceId, page], ...read().filter(([id]) => id !== referenceId)].slice(0, MAX)));
  } catch {
    // Storage full or blocked: it opens on the first page.
  }
}
