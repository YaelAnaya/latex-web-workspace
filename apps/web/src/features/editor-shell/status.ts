export const BUILD_FRESHNESS = { NONE: 'none', FRESH: 'fresh', STALE: 'stale', RUNNING: 'running', FAILED: 'failed' } as const;
export type BuildFreshness = (typeof BUILD_FRESHNESS)[keyof typeof BUILD_FRESHNESS];

export const TEXLAB = {
  READY: 'ready',
  STARTING: 'starting',
  RESTARTING: 'restarting',
  RECONNECTING: 'reconnecting',
  UNAVAILABLE: 'unavailable',
  /** Project not trusted: LSP disabled until a human trusts it. */
  UNTRUSTED: 'untrusted',
} as const;
export type TexlabStatus = (typeof TEXLAB)[keyof typeof TEXLAB];
