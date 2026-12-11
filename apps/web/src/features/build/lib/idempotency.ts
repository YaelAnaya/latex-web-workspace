import { isApiError } from '@latexws/api-client';

/**
 * Idempotency keys for `POST P/builds` (TRD §5, BACKEND_SCHEMA §2).
 *
 * One key per *user intent*: retrying the same request (same fingerprint)
 * after a network failure or a retryable 5xx reuses the key, so the server
 * returns the build it may already have created instead of queueing a
 * second one. A success or a definitive error (4xx) settles the intent and
 * the next click gets a fresh key.
 */
export class IdempotencyKeys {
  private readonly pending = new Map<string, string>();
  private readonly generate: () => string;

  constructor(generate: () => string = () => crypto.randomUUID()) {
    this.generate = generate;
  }

  keyFor(fingerprint: string): string {
    let key = this.pending.get(fingerprint);
    if (!key) {
      key = this.generate();
      this.pending.set(fingerprint, key);
    }
    return key;
  }

  /** Call when the request finished. Keeps the key only if the outcome is unknown (retryable). */
  settle(fingerprint: string, error?: unknown): void {
    if (error !== undefined && isRetryable(error)) return;
    this.pending.delete(fingerprint);
  }

  has(fingerprint: string): boolean {
    return this.pending.has(fingerprint);
  }
}

/** Network failures and retryable problems leave the server-side outcome unknown. */
export function isRetryable(error: unknown): boolean {
  if (!isApiError(error)) return true;
  return error.retryable || error.status === 0 || error.status >= 500;
}

/** Stable fingerprint of a build request (mirrors the server's `fingerprint()`). */
export function buildFingerprint(request: { rootTex?: string | null; engine?: string | null; savedOnly?: boolean }): string {
  return JSON.stringify({ rootTex: request.rootTex ?? null, engine: request.engine ?? null, savedOnly: request.savedOnly ?? false });
}
