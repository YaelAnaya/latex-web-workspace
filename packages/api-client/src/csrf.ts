/**
 * CSRF token holder. The token comes from the `POST /api/v1/auth/session`
 * response body and is kept in memory only — never localStorage/sessionStorage
 * (docs/TRD.md §8). A page reload loses it; the app then re-reads it from
 * `GET /api/v1/auth/session` (its `csrfToken` member) or the user logs in again.
 */
export interface CsrfStore {
  get(): string | null;
  set(token: string | null): void;
}

export function createCsrfStore(): CsrfStore {
  let token: string | null = null;
  return {
    get: () => token,
    set: (next) => {
      token = next;
    },
  };
}

export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isMutation(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

export const CSRF_HEADER = 'X-CSRF-Token';
