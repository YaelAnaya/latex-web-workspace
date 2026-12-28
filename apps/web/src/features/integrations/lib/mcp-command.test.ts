import { describe, expect, it } from 'vitest';
import {
  isApplyEnabled,
  mcpClientConfig,
  mcpCommandLine,
  mcpFlags,
  READ_ONLY_SELECTION,
  shellQuote,
  toggleCapability,
  type McpSelection,
} from './mcp-command';

describe('mcp command generation', () => {
  it('is read-only by default (no flags)', () => {
    expect(mcpFlags(READ_ONLY_SELECTION)).toEqual([]);
    expect(mcpCommandLine('thesis', READ_ONLY_SELECTION)).toBe('latexws-mcp --project thesis');
  });

  it('adds the allow flags in a stable order', () => {
    const all: McpSelection = { propose: true, apply: true, build: true, gitRead: true, research: true, libraryProposals: true };
    expect(mcpCommandLine('thesis', all)).toBe('latexws-mcp --project thesis --allow-propose --allow-apply --allow-build --allow-git-read --allow-research --allow-library-proposals');
    expect(mcpFlags({ ...READ_ONLY_SELECTION, gitRead: true, propose: true })).toEqual(['--allow-propose', '--allow-git-read']);
  });

  it('only allows apply together with propose', () => {
    expect(isApplyEnabled(READ_ONLY_SELECTION)).toBe(false);
    const proposing = toggleCapability(READ_ONLY_SELECTION, 'propose', true);
    expect(isApplyEnabled(proposing)).toBe(true);
    const applying = toggleCapability(proposing, 'apply', true);
    expect(mcpFlags(applying)).toEqual(['--allow-propose', '--allow-apply']);
    // Unchecking propose also clears apply.
    const back = toggleCapability(applying, 'propose', false);
    expect(back.apply).toBe(false);
    expect(mcpFlags(back)).toEqual([]);
    // A stale apply without propose never reaches the command line.
    expect(mcpFlags({ ...READ_ONLY_SELECTION, apply: true })).toEqual([]);
  });

  it('quotes project names for the shell but not for JSON', () => {
    expect(shellQuote("Mi tesis's")).toBe(`'Mi tesis'\\''s'`);
    expect(mcpCommandLine('papers/mi tesis', READ_ONLY_SELECTION)).toBe("latexws-mcp --project 'papers/mi tesis'");
    expect(JSON.parse(mcpClientConfig('mi tesis', READ_ONLY_SELECTION))).toEqual({
      mcpServers: { 'latex-workspace': { command: 'latexws-mcp', args: ['--project', 'mi tesis'] } },
    });
  });

  it('produces the MCP client config snippet with the chosen flags', () => {
    expect(JSON.parse(mcpClientConfig('thesis', { ...READ_ONLY_SELECTION, propose: true }))).toEqual({
      mcpServers: { 'latex-workspace': { command: 'latexws-mcp', args: ['--project', 'thesis', '--allow-propose'] } },
    });
  });
});
