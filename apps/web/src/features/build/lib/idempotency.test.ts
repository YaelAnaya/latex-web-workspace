import { ApiError } from '@latexws/api-client';
import { describe, expect, it } from 'vitest';
import { buildFingerprint, IdempotencyKeys, isRetryable } from './idempotency';

const apiError = (status: number, code: string, retryable = false) =>
  new ApiError({ code, status, detail: code, requestId: null, retryable });

describe('IdempotencyKeys', () => {
  const sequence = () => {
    let n = 0;
    return () => `key-${++n}`;
  };

  it('reuses the key for the same intent until it settles', () => {
    const keys = new IdempotencyKeys(sequence());
    const intent = buildFingerprint({ savedOnly: false });
    expect(keys.keyFor(intent)).toBe('key-1');
    expect(keys.keyFor(intent)).toBe('key-1');
  });

  it('keeps the key after a network failure or retryable 5xx (outcome unknown)', () => {
    const keys = new IdempotencyKeys(sequence());
    const intent = buildFingerprint({ savedOnly: false });
    keys.keyFor(intent);
    keys.settle(intent, apiError(0, 'NETWORK_ERROR', true));
    expect(keys.keyFor(intent)).toBe('key-1');
    keys.settle(intent, apiError(503, 'WORKER_UNAVAILABLE', true));
    expect(keys.keyFor(intent)).toBe('key-1');
  });

  it('issues a new key after success or a definitive 4xx', () => {
    const keys = new IdempotencyKeys(sequence());
    const intent = buildFingerprint({ savedOnly: false });
    keys.keyFor(intent);
    keys.settle(intent);
    expect(keys.keyFor(intent)).toBe('key-2');
    keys.settle(intent, apiError(409, 'PROJECT_NOT_TRUSTED'));
    expect(keys.keyFor(intent)).toBe('key-3');
  });

  it('different parameters are different intents', () => {
    const keys = new IdempotencyKeys(sequence());
    expect(keys.keyFor(buildFingerprint({ savedOnly: false }))).not.toBe(keys.keyFor(buildFingerprint({ savedOnly: true })));
  });

  it('classifies retryable errors', () => {
    expect(isRetryable(new TypeError('fetch failed'))).toBe(true);
    expect(isRetryable(apiError(502, 'BAD_GATEWAY'))).toBe(true);
    expect(isRetryable(apiError(422, 'ROOT_TEX_INVALID'))).toBe(false);
  });
});
