import { isApiError } from '@latexws/api-client';

export const GIT_ERROR = {
  NOT_TRUSTED: 'PROJECT_NOT_TRUSTED',
  CONFIG_UNSAFE: 'GIT_CONFIG_UNSAFE',
  UNAVAILABLE: 'GIT_UNAVAILABLE',
  STATUS_CHANGED: 'GIT_STATUS_CHANGED',
  IDENTITY_REQUIRED: 'GIT_IDENTITY_REQUIRED',
  NOTHING_STAGED: 'GIT_NOTHING_STAGED',
  DETACHED_HEAD: 'GIT_DETACHED_HEAD',
  CONFLICTS: 'GIT_CONFLICTS',
  OPERATION_IN_PROGRESS: 'GIT_OPERATION_IN_PROGRESS',
  REPOSITORY_EXISTS: 'GIT_REPOSITORY_EXISTS',
  PARENT_REPOSITORY: 'GIT_PARENT_REPOSITORY',
} as const;
export type GitErrorCode = (typeof GIT_ERROR)[keyof typeof GIT_ERROR];

export function gitErrorCode(error: unknown): string | null {
  return isApiError(error) ? error.code : null;
}

export function isGitErrorCode(error: unknown, code: GitErrorCode): boolean {
  return gitErrorCode(error) === code;
}

/** `unsafeKeys` problem member of GIT_CONFIG_UNSAFE (empty when absent or malformed). */
export function unsafeConfigKeys(error: unknown): string[] {
  if (!isApiError(error)) return [];
  const keys = error.extensions['unsafeKeys'];
  return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : [];
}

/** Failures that will not fix themselves: do not retry them. */
export function isDefinitiveGitError(error: unknown): boolean {
  return isApiError(error) && (error.status >= 400 && error.status < 500 || error.code === GIT_ERROR.UNAVAILABLE);
}
