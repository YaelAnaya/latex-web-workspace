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
    filtered: (status: string, spaceId: string | null) => ['projects', 'list', status, spaceId] as const,
    detail: (projectId: string) => ['projects', projectId] as const,
  },
  spaces: {
    all: () => ['spaces'] as const,
    detail: (spaceId: string) => ['spaces', spaceId] as const,
  },
  /**
   * What importing a draft into the library would do. Outside `library`: the import's own refresh of
   * the library must not ask for the preview of what was just imported.
   */
  importPreview: (bibtex: string) => ['import-preview', bibtex] as const,
  /** Reference library (ADR-0007 §3). Every library write invalidates `all()`. */
  library: {
    all: () => ['library'] as const,
    list: () => ['library', 'list'] as const,
    search: (query: string) => ['library', 'search', query] as const,
    /** How a person organises it (ADR-0016). */
    collections: () => ['library', 'collections'] as const,
    tags: () => ['library', 'tags'] as const,
    /** References agents suggest, waiting for a person (ADR-0011). */
    proposals: (status: string) => ['library', 'proposals', status] as const,
    /** A research session with its queries (ADR-0013). */
    researchSession: (sessionId: string) => ['library', 'research-session', sessionId] as const,
    /** Notes and highlights on the PDF of a reference (ADR-0017). */
    annotations: (referenceId: string) => ['library', 'annotations', referenceId] as const,
    /** Where a looked-up citation stands against the library (ADR-0009). */
    placement: (bibtex: string) => ['library', 'placement', bibtex] as const,
  },
  /** BibTeX of a link, from the DOI registries (ADR-0009). Not a library query: no library write changes it. */
  linkCitation: (link: string) => ['link-citation', link] as const,
  /** Folders of the projects root (register-folder picker). */
  directoriesAll: () => ['projects-root', 'directories'] as const,
  directories: (parent: string) => ['projects-root', 'directories', parent] as const,
  /** Scholarly providers of the research server (ADR-0011). */
  researchProviders: () => ['research', 'providers'] as const,
  /** Projects with research and what waits in each (sidebar). */
  researchSummary: () => ['research', 'summary'] as const,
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
    researchSessions: () => ['projects', projectId, 'research', 'sessions'] as const,
    /** Reviews, evidence and gaps (ADR-0018). */
    findings: () => ['projects', projectId, 'research', 'findings'] as const,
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
