/**
 * Query key factory. Keys are scoped by project (and revision where it
 * applies) so mutations can invalidate selectively (TRD §2).
 */
export const queryKeys = {
  health: () => ['health'] as const,
  projects: {
    all: () => ['projects'] as const,
    list: () => ['projects', 'list'] as const,
    /** Filtered lists share the `list()` prefix, so invalidating `list()` refreshes them all. */
    filtered: (status: string, workspaceId: string | null) => ['projects', 'list', status, workspaceId] as const,
    detail: (projectId: string) => ['projects', projectId] as const,
  },
  workspaces: {
    all: () => ['workspaces'] as const,
    detail: (workspaceId: string) => ['workspaces', workspaceId] as const,
  },
  /** Reference library (ADR-0007 §3). Every library write invalidates `all()`. */
  library: {
    all: () => ['library'] as const,
    list: () => ['library', 'list'] as const,
    search: (query: string) => ['library', 'search', query] as const,
    detail: (referenceId: string) => ['library', 'detail', referenceId] as const,
  },
  /** Folders of the projects root (register-folder picker). */
  directoriesAll: () => ['projects-root', 'directories'] as const,
  directories: (parent: string) => ['projects-root', 'directories', parent] as const,
  gitIdentity: () => ['git', 'identity'] as const,
  project: (projectId: string) => ({
    files: (parent: string) => ['projects', projectId, 'files', parent] as const,
    document: (path: string) => ['projects', projectId, 'document', path] as const,
    builds: () => ['projects', projectId, 'builds'] as const,
    build: (buildId: string) => ['projects', projectId, 'builds', buildId] as const,
    buildLogs: (buildId: string) => ['projects', projectId, 'builds', buildId, 'logs'] as const,
    latestArtifact: () => ['projects', projectId, 'artifacts', 'latest'] as const,
    diagnostics: (source: string) => ['projects', projectId, 'diagnostics', source] as const,
    bibliography: () => ['projects', projectId, 'bibliography'] as const,
    /** Library references this project uses. */
    references: () => ['projects', projectId, 'references'] as const,
    /** State of the generated `pliego.bib`. */
    libraryFile: () => ['projects', projectId, 'library-file'] as const,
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
