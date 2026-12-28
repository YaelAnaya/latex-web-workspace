/**
 * Capabilities of the `latexws-mcp` stdio adapter. The adapter is read-only unless a flag
 * is passed; tools that are not allowed are not even listed to the agent.
 */
export const MCP_CAPABILITIES = {
  PROPOSE: 'propose',
  APPLY: 'apply',
  BUILD: 'build',
  GIT_READ: 'gitRead',
  RESEARCH: 'research',
  LIBRARY_PROPOSALS: 'libraryProposals',
} as const;
export type McpCapability = (typeof MCP_CAPABILITIES)[keyof typeof MCP_CAPABILITIES];

/** Display and flag order. */
export const MCP_CAPABILITY_ORDER: readonly McpCapability[] = [
  MCP_CAPABILITIES.PROPOSE,
  MCP_CAPABILITIES.APPLY,
  MCP_CAPABILITIES.BUILD,
  MCP_CAPABILITIES.GIT_READ,
  MCP_CAPABILITIES.RESEARCH,
  MCP_CAPABILITIES.LIBRARY_PROPOSALS,
];

export const MCP_FLAGS: Record<McpCapability, string> = {
  propose: '--allow-propose',
  apply: '--allow-apply',
  build: '--allow-build',
  gitRead: '--allow-git-read',
  research: '--allow-research',
  libraryProposals: '--allow-library-proposals',
};

export const MCP_SERVER_NAME = 'latex-workspace';
export const MCP_COMMAND = 'latexws-mcp';

export type McpSelection = Readonly<Record<McpCapability, boolean>>;

export const READ_ONLY_SELECTION: McpSelection = { propose: false, apply: false, build: false, gitRead: false, research: false, libraryProposals: false };

/** `--allow-apply` is only meaningful together with `--allow-propose` (the adapter refuses it otherwise). */
export function toggleCapability(selection: McpSelection, capability: McpCapability, on: boolean): McpSelection {
  const next = { ...selection, [capability]: on };
  if (capability === MCP_CAPABILITIES.PROPOSE && !on) next.apply = false;
  return next;
}

export const isApplyEnabled = (selection: McpSelection): boolean => selection.propose;

/** Flags for the checked capabilities, in a stable order. */
export function mcpFlags(selection: McpSelection): string[] {
  return MCP_CAPABILITY_ORDER.filter((capability) => selection[capability] && (capability !== MCP_CAPABILITIES.APPLY || selection.propose)).map(
    (capability) => MCP_FLAGS[capability],
  );
}

/** Arguments after `latexws-mcp` (unquoted: used for the JSON config). */
export function mcpArgs(projectName: string, selection: McpSelection): string[] {
  return ['--project', projectName, ...mcpFlags(selection)];
}

const SAFE_SHELL_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** POSIX shell quoting; plain words are left as they are. */
export function shellQuote(value: string): string {
  if (SAFE_SHELL_WORD.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** `latexws-mcp --project <name> [flags]` ready to paste in a shell. */
export function mcpCommandLine(projectName: string, selection: McpSelection): string {
  return [MCP_COMMAND, ...mcpArgs(projectName, selection).map(shellQuote)].join(' ');
}

/** JSON snippet for MCP clients that read an `mcpServers` map. */
export function mcpClientConfig(projectName: string, selection: McpSelection): string {
  return JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { command: MCP_COMMAND, args: mcpArgs(projectName, selection) } } }, null, 2);
}
