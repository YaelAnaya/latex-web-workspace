import type { PrincipalInfo, PrincipalKind, TokenCreateRequest, TokenScope } from '@/lib/api-contract';

export const TOKEN_KINDS = { MCP: 'mcp', CLI: 'cli' } as const;
export type TokenKind = Extract<PrincipalKind, 'mcp' | 'cli'>;

export const SCOPES = {
  PROJECT_READ: 'project:read',
  FILES_WRITE: 'files:write',
  BUILDS_READ: 'builds:read',
  BUILDS_RUN: 'builds:run',
  GIT_READ: 'git:read',
  GIT_WRITE: 'git:write',
  PATCHES_PROPOSE: 'patches:propose',
  PATCHES_APPLY: 'patches:apply',
  ADMIN: 'admin',
} as const satisfies Record<string, TokenScope>;

/** Scopes an MCP token starts with (read-only; docs/UX_UI_DESIGN_BRIEF.md §8). */
export const MCP_DEFAULT_SCOPES: readonly TokenScope[] = [SCOPES.PROJECT_READ, SCOPES.BUILDS_READ];
export const CLI_DEFAULT_SCOPES: readonly TokenScope[] = [SCOPES.PROJECT_READ, SCOPES.BUILDS_READ];

/** Scopes that can be granted to an MCP token. `admin` and human-only scopes (`files:write`, `git:write`) never. */
export const MCP_SELECTABLE_SCOPES: readonly TokenScope[] = [
  SCOPES.PROJECT_READ,
  SCOPES.BUILDS_READ,
  SCOPES.PATCHES_PROPOSE,
  SCOPES.PATCHES_APPLY,
  SCOPES.BUILDS_RUN,
  SCOPES.GIT_READ,
];

/** CLI tokens may also write directly (a human running `latexws`), but still never `admin`. */
export const CLI_SELECTABLE_SCOPES: readonly TokenScope[] = [
  ...MCP_SELECTABLE_SCOPES,
  SCOPES.FILES_WRITE,
  SCOPES.GIT_WRITE,
];

/** i18n key segment of each scope (`:` is the i18next namespace separator, so it cannot be a key). */
export const SCOPE_I18N = {
  'project:read': 'projectRead',
  'builds:read': 'buildsRead',
  'patches:propose': 'patchesPropose',
  'patches:apply': 'patchesApply',
  'builds:run': 'buildsRun',
  'git:read': 'gitRead',
  'files:write': 'filesWrite',
  'git:write': 'gitWrite',
  admin: 'admin',
} as const satisfies Record<TokenScope, string>;

/** Scopes the user cannot untick: reading the project is the baseline of any token. */
export const REQUIRED_SCOPES: readonly TokenScope[] = [SCOPES.PROJECT_READ];

export const selectableScopes = (kind: TokenKind): readonly TokenScope[] => (kind === TOKEN_KINDS.MCP ? MCP_SELECTABLE_SCOPES : CLI_SELECTABLE_SCOPES);
export const defaultScopes = (kind: TokenKind): readonly TokenScope[] => (kind === TOKEN_KINDS.MCP ? MCP_DEFAULT_SCOPES : CLI_DEFAULT_SCOPES);

/** Scopes that let the token change something (shown with a warning tone). */
export const SENSITIVE_SCOPES: ReadonlySet<TokenScope> = new Set<TokenScope>([
  SCOPES.PATCHES_APPLY,
  SCOPES.BUILDS_RUN,
  SCOPES.FILES_WRITE,
  SCOPES.GIT_WRITE,
]);

export interface TtlOption {
  id: string;
  seconds: number;
}

export const TTL_OPTIONS: readonly TtlOption[] = [
  { id: '1h', seconds: 3600 },
  { id: '1d', seconds: 86_400 },
  { id: '7d', seconds: 7 * 86_400 },
  { id: '30d', seconds: 30 * 86_400 },
  { id: '90d', seconds: 90 * 86_400 },
];
export const DEFAULT_TTL_ID = '7d';
export const LABEL_MAX = 100;

export interface TokenDraft {
  kind: TokenKind;
  label: string;
  projectId: string | null;
  scopes: readonly TokenScope[];
  ttlId: string;
}

export function emptyDraft(kind: TokenKind = TOKEN_KINDS.MCP, projectId: string | null = null): TokenDraft {
  return { kind, label: '', projectId, scopes: defaultScopes(kind), ttlId: DEFAULT_TTL_ID };
}

/** Changing the kind resets the scopes to that kind's read-only defaults. */
export function withKind(draft: TokenDraft, kind: TokenKind): TokenDraft {
  return { ...draft, kind, scopes: defaultScopes(kind) };
}

export function toggleScope(draft: TokenDraft, scope: TokenScope, on: boolean): TokenDraft {
  if (REQUIRED_SCOPES.includes(scope) || !selectableScopes(draft.kind).includes(scope)) return draft;
  const without = draft.scopes.filter((s) => s !== scope);
  return { ...draft, scopes: on ? [...without, scope] : without };
}

export const DRAFT_ERROR = {
  LABEL_REQUIRED: 'labelRequired',
  LABEL_TOO_LONG: 'labelTooLong',
  PROJECT_REQUIRED: 'projectRequired',
  NO_SCOPES: 'noScopes',
} as const;
export type DraftError = (typeof DRAFT_ERROR)[keyof typeof DRAFT_ERROR];

/** MCP tokens must be bound to one project (docs/CLI_MCP.md); CLI tokens may be instance-wide. */
export function validateDraft(draft: TokenDraft): DraftError[] {
  const errors: DraftError[] = [];
  const label = draft.label.trim();
  if (label === '') errors.push(DRAFT_ERROR.LABEL_REQUIRED);
  else if (label.length > LABEL_MAX) errors.push(DRAFT_ERROR.LABEL_TOO_LONG);
  if (draft.kind === TOKEN_KINDS.MCP && !draft.projectId) errors.push(DRAFT_ERROR.PROJECT_REQUIRED);
  if (draft.scopes.length === 0) errors.push(DRAFT_ERROR.NO_SCOPES);
  return errors;
}

export function toRequest(draft: TokenDraft): TokenCreateRequest {
  const ttl = TTL_OPTIONS.find((o) => o.id === draft.ttlId) ?? TTL_OPTIONS.find((o) => o.id === DEFAULT_TTL_ID)!;
  const scopes = selectableScopes(draft.kind).filter((s) => draft.scopes.includes(s));
  return {
    kind: draft.kind,
    label: draft.label.trim(),
    scopes,
    projectId: draft.projectId,
    ttlSeconds: ttl.seconds,
  };
}

/** Profile name suggested for `latexws` (lowercase, dashes; the CLI profile is a file name). */
export function suggestProfileName(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'agent' : slug.slice(0, 40);
}

const CLI_PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** What the user typed if the CLI accepts it as a profile name, else a safe slug of it. */
export function cliProfileName(input: string): string {
  const name = input.trim();
  return CLI_PROFILE_NAME.test(name) ? name : suggestProfileName(name);
}

/**
 * Commands that store the freshly created token in a CLI profile (`latexws profile add`).
 * The token is piped through stdin, never placed in argv or shell history.
 */
export function profileAddCommands(profile: string): { clipboard: string; portable: string } {
  const add = `latexws profile add ${cliProfileName(profile)} --token-stdin`;
  return {
    clipboard: `pbpaste | ${add}`,
    portable: `printf 'Token: '; read -rs T; echo; printf '%s' "$T" | ${add}; unset T`,
  };
}

/**
 * Client config for `mcpServers` clients (docs/CLI_MCP.md §3). References a profile
 * name only: the secret never appears in the snippet.
 */
export function mcpClientConfig(profile: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'latex-workspace': { command: 'latexws-mcp', args: ['--profile', profile, '--transport', 'stdio'] },
      },
    },
    null,
    2,
  );
}

export const TOKEN_STATE = { ACTIVE: 'active', REVOKED: 'revoked', EXPIRED: 'expired' } as const;
export type TokenState = (typeof TOKEN_STATE)[keyof typeof TOKEN_STATE];

export function tokenState(token: Pick<PrincipalInfo, 'revokedAt' | 'expiresAt'>, now: number): TokenState {
  if (token.revokedAt) return TOKEN_STATE.REVOKED;
  return Date.parse(token.expiresAt) <= now ? TOKEN_STATE.EXPIRED : TOKEN_STATE.ACTIVE;
}
