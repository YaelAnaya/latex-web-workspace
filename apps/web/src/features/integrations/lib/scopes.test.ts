import { describe, expect, it } from 'vitest';
import {
  CLI_SELECTABLE_SCOPES,
  cliProfileName,
  DRAFT_ERROR,
  emptyDraft,
  mcpClientConfig,
  MCP_DEFAULT_SCOPES,
  MCP_SELECTABLE_SCOPES,
  profileAddCommands,
  suggestProfileName,
  toggleScope,
  toRequest,
  TOKEN_KINDS,
  tokenState,
  validateDraft,
  withKind,
} from './scopes';

describe('token drafts', () => {
  it('an MCP draft starts read-only', () => {
    expect(emptyDraft(TOKEN_KINDS.MCP).scopes).toEqual(['project:read', 'builds:read']);
    expect(emptyDraft(TOKEN_KINDS.MCP).scopes).toEqual([...MCP_DEFAULT_SCOPES]);
  });

  it('an MCP token requires a project, a label and at least one scope', () => {
    expect(validateDraft(emptyDraft(TOKEN_KINDS.MCP))).toEqual([DRAFT_ERROR.LABEL_REQUIRED, DRAFT_ERROR.PROJECT_REQUIRED]);
    expect(validateDraft({ ...emptyDraft(TOKEN_KINDS.MCP), label: 'agent', projectId: 'p1' })).toEqual([]);
    expect(validateDraft({ ...emptyDraft(TOKEN_KINDS.MCP), label: 'agent', projectId: 'p1', scopes: [] })).toEqual([DRAFT_ERROR.NO_SCOPES]);
    expect(validateDraft({ ...emptyDraft(TOKEN_KINDS.MCP), label: '  ', projectId: 'p1' })).toEqual([DRAFT_ERROR.LABEL_REQUIRED]);
    expect(validateDraft({ ...emptyDraft(TOKEN_KINDS.MCP), label: 'x'.repeat(101), projectId: 'p1' })).toEqual([DRAFT_ERROR.LABEL_TOO_LONG]);
  });

  it('a CLI token may be instance-wide', () => {
    expect(validateDraft({ ...emptyDraft(TOKEN_KINDS.CLI), label: 'me' })).toEqual([]);
  });

  it('never offers admin, and keeps human-only scopes away from MCP', () => {
    expect(MCP_SELECTABLE_SCOPES).not.toContain('admin');
    expect(CLI_SELECTABLE_SCOPES).not.toContain('admin');
    expect(MCP_SELECTABLE_SCOPES).not.toContain('files:write');
    expect(MCP_SELECTABLE_SCOPES).not.toContain('git:write');
    const draft = emptyDraft(TOKEN_KINDS.MCP);
    expect(toggleScope(draft, 'admin', true)).toBe(draft);
    expect(toggleScope(draft, 'files:write', true)).toBe(draft);
  });

  it('toggles optional scopes but keeps project:read', () => {
    const draft = emptyDraft(TOKEN_KINDS.MCP);
    const withPropose = toggleScope(draft, 'patches:propose', true);
    expect(withPropose.scopes).toContain('patches:propose');
    expect(toggleScope(withPropose, 'patches:propose', false).scopes).toEqual(['project:read', 'builds:read']);
    expect(toggleScope(draft, 'project:read', false)).toBe(draft);
  });

  it('switching the kind resets the scopes', () => {
    const widened = toggleScope(emptyDraft(TOKEN_KINDS.MCP), 'patches:apply', true);
    expect(withKind(widened, TOKEN_KINDS.CLI).scopes).toEqual(['project:read', 'builds:read']);
  });

  it('builds the API request with a TTL in seconds and the trimmed label', () => {
    const request = toRequest({ ...emptyDraft(TOKEN_KINDS.MCP, 'p1'), label: '  thesis  ', ttlId: '1d' });
    expect(request).toEqual({ kind: 'mcp', label: 'thesis', scopes: ['project:read', 'builds:read'], projectId: 'p1', ttlSeconds: 86_400 });
  });
});

describe('client configuration', () => {
  it('references the profile, never a secret', () => {
    const config = JSON.parse(mcpClientConfig('thesis-agent'));
    expect(config.mcpServers['latex-workspace']).toEqual({ command: 'latexws-mcp', args: ['--profile', 'thesis-agent', '--transport', 'stdio'] });
  });

  it('builds the real `profile add` commands, token via stdin only', () => {
    const { clipboard, portable } = profileAddCommands('thesis-agent');
    expect(clipboard).toBe('pbpaste | latexws profile add thesis-agent --token-stdin');
    expect(portable).toContain('read -rs T');
    expect(portable).toContain("printf '%s' \"$T\" | latexws profile add thesis-agent --token-stdin");
    expect(portable).not.toContain('login');
  });

  it('never lets a profile name inject shell syntax', () => {
    expect(cliProfileName('ok.name_1')).toBe('ok.name_1');
    expect(cliProfileName('x; rm -rf ~')).toBe('x-rm-rf');
    expect(profileAddCommands('$(whoami)').clipboard).toBe('pbpaste | latexws profile add whoami --token-stdin');
    expect(cliProfileName('')).toBe('agent');
  });

  it('suggests a file-safe profile name', () => {
    expect(suggestProfileName('  Agente Tesis #1 ')).toBe('agente-tesis-1');
    expect(suggestProfileName('***')).toBe('agent');
  });
});

describe('tokenState', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  it('classifies revoked, expired and active tokens', () => {
    expect(tokenState({ revokedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' }, now)).toBe('revoked');
    expect(tokenState({ revokedAt: null, expiresAt: '2026-12-09T00:00:00Z' }, now)).toBe('expired');
    expect(tokenState({ revokedAt: null, expiresAt: '2027-01-01T00:00:00Z' }, now)).toBe('active');
  });
});
