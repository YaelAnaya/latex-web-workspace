import { ApiError } from '@latexws/api-client';
import { describe, expect, it } from 'vitest';
import { GIT_ERROR, isDefinitiveGitError, isGitErrorCode, unsafeConfigKeys } from './errors';

const apiError = (code: string, status: number, extensions?: Record<string, unknown>) =>
  new ApiError({ code, status, detail: code, requestId: null, retryable: false, extensions });

describe('git errors', () => {
  it('matches codes and extracts unsafe keys', () => {
    const error = apiError(GIT_ERROR.CONFIG_UNSAFE, 409, { unsafeKeys: ['core.fsmonitor', 'alias.x', 3] });
    expect(isGitErrorCode(error, GIT_ERROR.CONFIG_UNSAFE)).toBe(true);
    expect(unsafeConfigKeys(error)).toEqual(['core.fsmonitor', 'alias.x']);
    expect(unsafeConfigKeys(new Error('x'))).toEqual([]);
  });

  it('does not retry 4xx or GIT_UNAVAILABLE but retries transient failures', () => {
    expect(isDefinitiveGitError(apiError(GIT_ERROR.NOT_TRUSTED, 409))).toBe(true);
    expect(isDefinitiveGitError(apiError(GIT_ERROR.UNAVAILABLE, 503))).toBe(true);
    expect(isDefinitiveGitError(apiError('HTTP_502', 502))).toBe(false);
    expect(isDefinitiveGitError(apiError('NETWORK_ERROR', 0))).toBe(false);
  });
});
