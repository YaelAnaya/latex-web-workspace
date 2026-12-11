/**
 * RFC 9457 problem details → typed ApiError.
 * Backend contract (docs/BACKEND_SCHEMA.md §2): `application/problem+json`
 * with `type,title,status,detail,code,requestId,retryable`.
 */

export const CLIENT_ERROR_CODE = {
  NETWORK: 'NETWORK_ERROR',
  ABORTED: 'ABORTED',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
} as const;

const STANDARD_PROBLEM_MEMBERS: ReadonlySet<string> = new Set(['type', 'title', 'status', 'detail', 'code', 'requestId', 'retryable', 'instance']);

const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 425, 429, 502, 503, 504]);

export interface ApiErrorInit {
  code: string;
  status: number;
  detail: string;
  requestId: string | null;
  retryable: boolean;
  title?: string | undefined;
  type?: string | undefined;
  /** Problem members beyond the standard ones (e.g. `currentHash` on 412). */
  extensions?: Record<string, unknown> | undefined;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail: string;
  readonly requestId: string | null;
  readonly retryable: boolean;
  readonly title: string | undefined;
  readonly type: string | undefined;
  readonly extensions: Readonly<Record<string, unknown>>;

  constructor(init: ApiErrorInit) {
    super(init.detail || init.title || init.code);
    this.name = 'ApiError';
    this.code = init.code;
    this.status = init.status;
    this.detail = init.detail;
    this.requestId = init.requestId;
    this.retryable = init.retryable;
    this.title = init.title;
    this.type = init.type;
    this.extensions = init.extensions ?? {};
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Builds an ApiError from a parsed body (any JSON, possibly not a problem
 * document) plus transport metadata. Never throws.
 */
export function problemToApiError(
  body: unknown,
  status: number,
  headers?: Pick<Headers, 'get'>,
): ApiError {
  const problem = isRecord(body) ? body : {};
  const statusFromBody = typeof problem.status === 'number' ? problem.status : undefined;
  const effectiveStatus = status || statusFromBody || 0;
  const title = str(problem.title);
  const detail = str(problem.detail) ?? title ?? (effectiveStatus ? `HTTP ${effectiveStatus}` : 'Request failed');
  const requestId = str(problem.requestId) ?? headers?.get('x-request-id') ?? null;
  const retryable =
    typeof problem.retryable === 'boolean' ? problem.retryable : RETRYABLE_STATUSES.has(effectiveStatus);
  const extensions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(problem)) {
    if (!STANDARD_PROBLEM_MEMBERS.has(key)) extensions[key] = value;
  }
  return new ApiError({
    extensions,
    code: str(problem.code) ?? `HTTP_${effectiveStatus}`,
    status: effectiveStatus,
    detail,
    requestId,
    retryable,
    title,
    type: str(problem.type),
  });
}

/** Reads a failed Response body (problem+json, JSON or text) into an ApiError. */
export async function responseToApiError(response: Response): Promise<ApiError> {
  let body: unknown;
  const contentType = response.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('json')) {
      body = await response.json();
    } else {
      const text = await response.text();
      body = text ? { detail: text.slice(0, 500) } : undefined;
    }
  } catch {
    body = undefined;
  }
  return problemToApiError(body, response.status, response.headers);
}

export function networkError(cause: unknown): ApiError {
  const aborted = cause instanceof DOMException && cause.name === 'AbortError';
  const err = new ApiError({
    code: aborted ? CLIENT_ERROR_CODE.ABORTED : CLIENT_ERROR_CODE.NETWORK,
    status: 0,
    detail: cause instanceof Error ? cause.message : 'Network request failed',
    requestId: null,
    retryable: !aborted,
  });
  return err;
}
