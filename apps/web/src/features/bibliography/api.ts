import { queryOptions, useQuery } from '@tanstack/react-query';
import type { components } from '@latexws/api-client';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { BIB_SOURCE, ISSUE_KIND, type BibIssue, type BibRecord, type IssueKind, type ServerIndex } from './lib/merge';

type Schemas = components['schemas'];

const PAGE_SIZE = 500;
/** Safety cap: 20 pages x 500 entries. */
const MAX_PAGES = 20;

const KINDS: readonly string[] = Object.values(ISSUE_KIND);

function toRecord(entry: Schemas['BibEntry']): BibRecord {
  return {
    key: entry.key,
    type: entry.type,
    author: entry.author ?? null,
    title: entry.title ?? null,
    year: entry.year ?? null,
    path: entry.path,
    range: entry.range,
    keyRange: entry.keyRange,
    live: false,
    source: entry.source === BIB_SOURCE.LIBRARY ? BIB_SOURCE.LIBRARY : BIB_SOURCE.PROJECT,
  };
}

function toIssue(warning: Schemas['BibWarning']): BibIssue {
  const kind: IssueKind = KINDS.includes(warning.kind) ? warning.kind : ISSUE_KIND.MALFORMED;
  return {
    kind,
    message: warning.message,
    reason: warning.reason ?? null,
    path: warning.path,
    range: warning.range ?? null,
    line: warning.line ?? null,
    key: warning.key ?? null,
  };
}

/** GET P/bibliography: the saved `.bib` files, every page (the panel filters and merges client-side). */
export async function fetchBibliography(projectId: string, signal?: AbortSignal): Promise<ServerIndex> {
  const entries: BibRecord[] = [];
  let warnings: BibIssue[] = [];
  let files: string[] = [];
  let libraryFiles: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data } = await api.typed.GET('/api/v1/projects/{projectId}/bibliography', {
      params: { path: { projectId }, query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } },
      signal,
    });
    const body = data as Schemas['BibliographyIndex'];
    entries.push(...body.entries.map(toRecord));
    warnings = body.warnings.map(toIssue);
    files = body.files.filter((f) => f.source !== BIB_SOURCE.LIBRARY).map((f) => f.path);
    libraryFiles = body.files.filter((f) => f.source === BIB_SOURCE.LIBRARY).map((f) => f.path);
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }
  return { entries, warnings, files, libraryFiles };
}

export function bibliographyQueryOptions(projectId: string) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).bibliography(),
    queryFn: ({ signal }) => fetchBibliography(projectId, signal),
  });
}

export function useBibliography(projectId: string) {
  return useQuery(bibliographyQueryOptions(projectId));
}
