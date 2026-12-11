import { isApiError } from '@latexws/api-client';
import { queryOptions, useMutation } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { DocumentSnapshot, DocumentWriteResult, Eol, Hash } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';

/**
 * GET P/document?path= → `{path, text (LF), diskHash, eol, bom}` (ETag = diskHash).
 * Feed the result into EditorSession.open(); callers fetch with `gcTime: 0` —
 * the CodeMirror state is the single owner of buffer text.
 */
export function documentQueryOptions(projectId: string, path: string) {
  return queryOptions({
    queryKey: queryKeys.project(projectId).document(path),
    queryFn: ({ signal }) => fetchDocument(projectId, path, signal),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}

export async function fetchDocument(projectId: string, path: string, signal?: AbortSignal): Promise<DocumentSnapshot> {
  const { data } = await api.typed.GET('/api/v1/projects/{projectId}/document', {
    params: { path: { projectId }, query: { path } },
    signal,
  });
  return data as DocumentSnapshot;
}

export interface SaveDocumentInput {
  path: string;
  /** LF text without BOM: the server re-applies `eol`/`bom`. */
  text: string;
  eol: Eol;
  bom: boolean;
  /** `If-Match` hash; ignored when `create` is set. */
  baseHash: Hash;
  /** Re-create a file deleted on disk (`If-None-Match: *`). */
  create?: boolean;
  /** Lease generation + buffer version: lets the server drop the matching draft. */
  generation?: string | null;
  version?: number | null;
}

export type SaveDocumentResult = DocumentWriteResult;

export async function saveDocument(projectId: string, input: SaveDocumentInput): Promise<SaveDocumentResult> {
  const body: {
    path: string;
    text: string;
    eol: 'LF' | 'CRLF';
    bom: boolean;
    generation?: string;
    version?: number;
  } = { path: input.path, text: input.text, eol: input.eol === 'CRLF' ? 'CRLF' : 'LF', bom: input.bom };
  if (input.generation && input.version != null) {
    body.generation = input.generation;
    body.version = input.version;
  }
  const header = input.create ? { 'If-None-Match': '*' } : { 'If-Match': `"${input.baseHash}"` };
  const { data } = await api.typed.PUT('/api/v1/projects/{projectId}/document', {
    params: { path: { projectId }, header },
    body,
  });
  return data!;
}

/**
 * PUT P/document with `If-Match: "<baseHash>"`. Errors are classified by
 * `classifySaveError` (412 external change, 409 lease/dirty, 422 encoding…).
 */
export function useSaveDocument(projectId: string) {
  return useMutation({
    mutationKey: ['projects', projectId, 'document', 'save'],
    mutationFn: (input: SaveDocumentInput) => saveDocument(projectId, input),
  });
}

export const SAVE_ERRORS = {
  CONFLICT: 'conflict',
  LEASE: 'lease',
  DIRTY: 'dirty',
  ENCODING: 'encoding',
  EOL: 'eol',
  TOO_LARGE: 'tooLarge',
  OFFLINE: 'offline',
  OTHER: 'other',
} as const;
export type SaveErrorKind = (typeof SAVE_ERRORS)[keyof typeof SAVE_ERRORS];

export interface ClassifiedSaveError {
  kind: SaveErrorKind;
  /** 412: hash currently on disk (null when the file was deleted). */
  currentHash?: string | null;
}

export function classifySaveError(error: unknown): ClassifiedSaveError {
  if (!isApiError(error)) return { kind: SAVE_ERRORS.OTHER };
  if (error.status === 0 && error.code === 'NETWORK_ERROR') return { kind: SAVE_ERRORS.OFFLINE };
  if (error.status === 412) {
    const current = error.extensions.currentHash;
    return { kind: SAVE_ERRORS.CONFLICT, currentHash: typeof current === 'string' ? current : null };
  }
  if (error.status === 409 && (error.code === 'LEASE_CONFLICT' || error.code === 'LEASE_LOST')) return { kind: SAVE_ERRORS.LEASE };
  if (error.status === 409 && error.code === 'DIRTY_DOCUMENT') return { kind: SAVE_ERRORS.DIRTY };
  if (error.code === 'UNSUPPORTED_ENCODING') return { kind: SAVE_ERRORS.ENCODING };
  if (error.code === 'EOL_CHOICE_REQUIRED') return { kind: SAVE_ERRORS.EOL };
  if (error.status === 413) return { kind: SAVE_ERRORS.TOO_LARGE };
  return { kind: SAVE_ERRORS.OTHER };
}
