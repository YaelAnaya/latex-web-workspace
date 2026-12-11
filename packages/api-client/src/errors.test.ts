import { describe, expect, it } from 'vitest';
import { problemToApiError, responseToApiError } from './errors';

describe('problem details parsing', () => {
  it('reads every RFC 9457 + extension field', () => {
    const err = problemToApiError(
      { type: 'https://latexws/errors/conflict', title: 'Conflict', status: 412, detail: 'Hash mismatch', code: 'HASH_MISMATCH', requestId: 'req-9', retryable: false },
      412,
    );
    expect(err).toMatchObject({ code: 'HASH_MISMATCH', status: 412, detail: 'Hash mismatch', requestId: 'req-9', retryable: false, title: 'Conflict' });
    expect(err.message).toBe('Hash mismatch');
  });

  it('falls back to HTTP_<status>, header request id and status-based retryable', () => {
    const headers = new Headers({ 'x-request-id': 'hdr-1' });
    const err = problemToApiError({ title: 'Service Unavailable' }, 503, headers);
    expect(err).toMatchObject({ code: 'HTTP_503', detail: 'Service Unavailable', requestId: 'hdr-1', retryable: true });
  });

  it('tolerates garbage bodies', () => {
    expect(problemToApiError('nope', 500)).toMatchObject({ code: 'HTTP_500', retryable: false, requestId: null });
    expect(problemToApiError([1, 2], 429)).toMatchObject({ code: 'HTTP_429', retryable: true });
  });

  it('parses non-JSON responses as text detail', async () => {
    const res = new Response('upstream exploded', { status: 502, headers: { 'content-type': 'text/plain' } });
    const err = await responseToApiError(res);
    expect(err).toMatchObject({ status: 502, code: 'HTTP_502', detail: 'upstream exploded', retryable: true });
  });

  it('survives invalid JSON with a problem content type', async () => {
    const res = new Response('{oops', { status: 500, headers: { 'content-type': 'application/problem+json' } });
    const err = await responseToApiError(res);
    expect(err).toMatchObject({ status: 500, code: 'HTTP_500' });
  });
});
