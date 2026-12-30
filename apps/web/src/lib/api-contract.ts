import type { components } from '@latexws/api-client';

/**
 * Web-facing DTO types.
 *
 * - Routes already exported by apps/api (health, auth/session, projects,
 *   projects-root/directories) are aliases of the generated OpenAPI schema.
 * - The rest are small hand-written domain constants (engines, statuses, ...)
 *   next to aliases of the generated schema. After an API change regenerate the
 *   types with `pnpm --filter @latexws/api-client generate`.
 */

type Schemas = components['schemas'];

export type Health = Schemas['HealthResponse'];
export type Project = Schemas['Project'];
export type ProjectSettings = Schemas['ProjectSettings'];
export type ProjectSettingsPatch = Schemas['ProjectSettingsPatch'];
export type ProjectList = Schemas['ProjectList'];
export type Space = Schemas['Space'];
export type SpaceList = Schemas['SpaceList'];

export const PROJECT_STATUSES = { ALL: 'all', ACTIVE: 'active', ARCHIVED: 'archived', TRASHED: 'trashed' } as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[keyof typeof PROJECT_STATUSES];
/** `template: 'minimal'` creates; omitting it registers an existing folder. */
export type CreateProjectRequest = Schemas['ProjectCreateRequest'];
export type ProjectsRootDirectory = Schemas['ProjectsRootDirectory'];
export type ProjectsRootDirectoryList = Schemas['ProjectsRootDirectoryList'];

export type Hash = string;

/** UTF-16, zero-based (LSP convention). */
export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface DocVersion {
  generation: string;
  version: number;
}

export const ENGINES = { PDFLATEX: 'pdflatex', XELATEX: 'xelatex', LUALATEX: 'lualatex' } as const;
export type Engine = (typeof ENGINES)[keyof typeof ENGINES];

export const EOLS = { LF: 'LF', CRLF: 'CRLF', MIXED: 'MIXED' } as const;
export type Eol = (typeof EOLS)[keyof typeof EOLS];

export interface DocumentSnapshot {
  path: string;
  text: string;
  diskHash: Hash;
  eol: Eol;
  bom: boolean;
}

export const BUILD_STATUSES = {
  QUEUED: 'queued',
  PREPARING: 'preparing',
  RUNNING: 'running',
  CANCELING: 'canceling',
  VALIDATING: 'validating',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELED: 'canceled',
  INTERRUPTED: 'interrupted',
} as const;
export type BuildStatus = (typeof BUILD_STATUSES)[keyof typeof BUILD_STATUSES];

export const BUILD_TRIGGERS = { MANUAL: 'manual', AUTO: 'auto', CLI: 'cli', MCP: 'mcp' } as const;
export type BuildTrigger = (typeof BUILD_TRIGGERS)[keyof typeof BUILD_TRIGGERS];

/* ----- builds, logs, diagnostics, artifacts, SyncTeX (generated from openapi.json) ----- */
export type Build = Schemas['Build'];
export type BuildList = Schemas['BuildList'];
export type BuildCreateRequest = Schemas['BuildCreateRequest'];
export type WorkerStatus = Schemas['WorkerStatus'];
export type LogChunk = Schemas['LogChunk'];
/** Build diagnostic as returned by `GET P/diagnostics?source=build`. */
export type BuildDiagnostic = Schemas['Diagnostic'];
export type BuildDiagnosticList = Schemas['DiagnosticList'];
export type Artifact = Schemas['Artifact'];
export type LatestArtifact = Schemas['LatestArtifact'];
export type ForwardSyncRequest = Schemas['ForwardSyncRequest'];
export type InverseSyncRequest = Schemas['InverseSyncRequest'];
export type SyncBoxesResult = Schemas['SyncBoxesResult'];
export type SyncLocationsResult = Schemas['SyncLocationsResult'];

export type DiagnosticSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface Diagnostic {
  source: 'lsp' | 'build';
  message: string;
  severity: DiagnosticSeverity;
  path?: string;
  range?: Range;
  version?: DocVersion;
  buildId?: string;
  stale: boolean;
  /** Build diagnostics: the tool that reported it (`tex`, `bibtex`, `biber`…) and its log excerpt. */
  tool?: string | null;
  raw?: string | null;
}

/** PDF user space, 1-based page, bottom-left origin, points. */
export type SyncBox = Schemas['SyncBox'];
export type SyncLocation = Schemas['SyncLocation'];
export type SyncRequest = ForwardSyncRequest | InverseSyncRequest;
export type SyncResult = SyncBoxesResult | SyncLocationsResult;

/* ---------- files, documents, recovery (generated) ---------- */

export const FILE_KINDS = { FILE: 'file', DIR: 'dir', ASSET: 'asset' } as const;
export type FileKind = (typeof FILE_KINDS)[keyof typeof FILE_KINDS];
/** One entry of `GET P/files` (one level, directories first). */
export type FileEntry = Schemas['FileEntry'];
export type FileList = Schemas['FileList'];
export type FileManifest = Schemas['FileManifest'];
export type FileRenameRequest = Schemas['FileRenameRequest'];
export type DocumentWriteRequest = Schemas['DocumentWriteRequest'];
export type DocumentWriteResult = Schemas['DocumentWriteResult'];
export type Draft = Schemas['Draft'];
export type DraftList = Schemas['DraftList'];
export type DraftWriteRequest = Schemas['DraftWriteRequest'];
export type Lease = Schemas['Lease'];
export type LeaseStatus = Schemas['LeaseStatus'];
export type ProjectSessionState = Schemas['SessionState'];
export type ProjectSessionTab = Schemas['SessionTab'];
export type ProjectSessionUpdate = Schemas['SessionUpdateRequest'];

/* ---------- git (generated) ---------- */
export type GitStatus = Schemas['GitStatus'];
export type GitFileChange = Schemas['GitFileChange'];
export type GitConflict = Schemas['GitConflict'];
export type GitDiff = Schemas['GitDiff'];
export type GitLog = Schemas['GitLog'];
export type GitCommitSummary = Schemas['GitCommitSummary'];
export type GitCommitRequest = Schemas['GitCommitRequest'];
export type GitCommitResult = Schemas['GitCommitResult'];
export type GitIdentity = Schemas['GitIdentity'];


/* ---------- reference library, ADR-0007 §3 (generated) ---------- */
export type Reference = Schemas['Reference'];
export type ReferenceList = Schemas['ReferenceList'];
export type ReferenceBatchResult = Schemas['ReferenceBatchResult'];
export type ResearchProvider = Schemas['ResearchProvider'];
export type ResearchProviderUpdate = Schemas['ResearchProviderUpdate'];
export type Collection = Schemas['Collection'];
export type Tag = Schemas['Tag'];
export type ReferenceProposal = Schemas['ReferenceProposal'];
export type ReferenceProposalDecision = Schemas['ReferenceProposalDecision'];
export type ResearchSessionDetail = Schemas['ResearchSessionDetail'];
export type Annotation = Schemas['Annotation'];
export type AnnotationColor = Annotation['color'];
export type ResearchFinding = Schemas['ResearchFinding'];
export type ResearchSession = Schemas['ResearchSession'];
export type ProjectResearchTotals = Schemas['ProjectResearchTotals'];
export type ImportPreview = Schemas['ImportPreview'];
export type ImportItem = Schemas['ImportItem'];
export type ImportWarning = Schemas['ImportWarning'];
export type ImportResult = Schemas['ImportResult'];
export type ImportResolution = NonNullable<Schemas['ImportRequest']['resolutions']>[string];
export type LibraryFileStatus = Schemas['LibraryFileStatus'];
export type LibraryFileState = LibraryFileStatus['state'];
export type AdoptEditsResult = Schemas['AdoptEditsResult'];

/* ---------- agent patch proposals, audit activity (generated) ---------- */
export type Proposal = Schemas['Proposal'];
export type ProposalSummary = Schemas['ProposalSummary'];
export type ProposalList = Schemas['ProposalList'];
export type ProposalApproveRequest = Schemas['ProposalApproveRequest'];
export type ActivityEvent = Schemas['ActivityEvent'];
export type ActivityList = Schemas['ActivityList'];
/** Self-declared client kind of a proposer / approver / activity actor. */
export type ClientKind = NonNullable<ProposalSummary['proposerKind']>;
