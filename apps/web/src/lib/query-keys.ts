/**
 * Query key factory. Keys are scoped by project (and revision where it
 * applies) so mutations can invalidate selectively (TRD §2).
 */
export const queryKeys = {
  health: () => ['health'] as const,
  session: () => ['auth', 'session'] as const,
  projects: {
    all: () => ['projects'] as const,
    list: () => ['projects', 'list'] as const,
    detail: (projectId: string) => ['projects', projectId] as const,
  },
  directories: (parent: string) => ['workspace', 'directories', parent] as const,
  gitIdentity: () => ['git', 'identity'] as const,
  tokens: () => ['tokens'] as const,
  project: (projectId: string) => ({
    files: (parent: string) => ['projects', projectId, 'files', parent] as const,
    document: (path: string) => ['projects', projectId, 'document', path] as const,
    builds: () => ['projects', projectId, 'builds'] as const,
    build: (buildId: string) => ['projects', projectId, 'builds', buildId] as const,
    buildLogs: (buildId: string) => ['projects', projectId, 'builds', buildId, 'logs'] as const,
    latestArtifact: () => ['projects', projectId, 'artifacts', 'latest'] as const,
    diagnostics: (source: string) => ['projects', projectId, 'diagnostics', source] as const,
    bibliography: () => ['projects', projectId, 'bibliography'] as const,
    git: () => ['projects', projectId, 'git'] as const,
    gitStatus: () => ['projects', projectId, 'git', 'status'] as const,
    gitDiff: (path: string, staged: boolean) => ['projects', projectId, 'git', 'diff', path, staged] as const,
    gitLog: () => ['projects', projectId, 'git', 'log'] as const,
    session: () => ['projects', projectId, 'session'] as const,
    drafts: () => ['projects', projectId, 'drafts'] as const,
    proposals: () => ['projects', projectId, 'proposals'] as const,
    proposalList: (status: string) => ['projects', projectId, 'proposals', 'list', status] as const,
    proposal: (proposalId: string) => ['projects', projectId, 'proposals', 'detail', proposalId] as const,
    activity: () => ['projects', projectId, 'activity'] as const,
  }),
};
