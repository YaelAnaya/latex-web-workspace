import type { Text } from '@codemirror/state';
import { isApiError } from '@latexws/api-client';
import { offsetToPosition } from '@/features/editor/lib/positions';
import type { ForwardSyncRequest, Hash, InverseSyncRequest, SyncBox, SyncLocation, SyncResult } from '@/lib/api-contract';
import { clientToPdfPoint, roundPoint, type PdfPagePoint, type ViewportLike } from './coordinates';

/**
 * SyncTeX client rules (FR-08, TRD §6). The server answers in unrotated PDF
 * user space; the client never "jumps" unless the source it would show is
 * the same revision the PDF was built from.
 */

/* ---------- forward: editor cursor → PDF boxes ---------- */

export interface ForwardSource {
  path: string;
  doc: Text;
  /** CodeMirror offset of the cursor (UTF-16 code units). */
  offset: number;
  /** Disk hash of the buffer's base revision. */
  baseHash: Hash;
  dirty: boolean;
}

export const FORWARD_BLOCKS = { DIRTY: 'dirty', NO_HASH: 'noHash' } as const;
export type ForwardBlock = (typeof FORWARD_BLOCKS)[keyof typeof FORWARD_BLOCKS];

export type ForwardPlan = { ok: true; request: ForwardSyncRequest } | { ok: false; reason: ForwardBlock };

/**
 * Builds the forward request: 0-based line and UTF-16 character (LSP
 * convention; the server maps to TeX's 1-based lines). A dirty buffer is not
 * what the PDF was built from, so we refuse instead of risking a wrong box.
 */
export function planForwardSync(source: ForwardSource): ForwardPlan {
  if (source.dirty) return { ok: false, reason: FORWARD_BLOCKS.DIRTY };
  if (!/^[0-9a-f]{64}$/.test(source.baseHash)) return { ok: false, reason: FORWARD_BLOCKS.NO_HASH };
  const offset = Math.max(0, Math.min(source.offset, source.doc.length));
  return {
    ok: true,
    request: { direction: 'forward', path: source.path, position: offsetToPosition(source.doc, offset), diskHash: source.baseHash },
  };
}

/* ---------- inverse: PDF point → source location ---------- */

/** Inverse SyncTeX is Alt+click (UX brief §5); other modifiers keep their usual meaning. */
export function isInverseSyncClick(event: Pick<MouseEvent, 'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'button'>): boolean {
  return event.button === 0 && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
}

/**
 * Click → inverse request. The point is taken relative to the page element's
 * CSS bounding rect and converted with the page viewport (never DPR, never a
 * hand-made Y flip), so zoom and /Rotate are handled by the viewport.
 */
export function inverseRequestFromClick(
  viewport: ViewportLike,
  pageRect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  page: number,
  clientX: number,
  clientY: number,
): InverseSyncRequest {
  const point = roundPoint(clientToPdfPoint(viewport, pageRect, clientX, clientY));
  return { direction: 'inverse', page, x: point.x, y: point.y };
}

export const inverseRequestFromPoint = (point: PdfPagePoint): InverseSyncRequest => ({ direction: 'inverse', ...point });

/** What the editor knows about the target file right now. */
export interface TargetBuffer {
  /** Disk hash of the buffer's base (or of the freshly fetched document). */
  baseHash: Hash;
  dirty: boolean;
}

export const INVERSE_BLOCKS = { DIRTY: 'dirty', HASH_MISMATCH: 'hashMismatch' } as const;
export type InverseBlock = (typeof INVERSE_BLOCKS)[keyof typeof INVERSE_BLOCKS];

export type InverseVerdict = { ok: true } | { ok: false; reason: InverseBlock };

/**
 * Guard before revealing an inverse-sync location: the location's `diskHash`
 * is the file as it was in the build snapshot. If the buffer has unsaved
 * edits or its base differs, the line may point elsewhere — warn, don't jump.
 */
export function checkInverseTarget(location: Pick<SyncLocation, 'diskHash'>, target: TargetBuffer): InverseVerdict {
  if (target.dirty) return { ok: false, reason: INVERSE_BLOCKS.DIRTY };
  if (target.baseHash !== location.diskHash) return { ok: false, reason: INVERSE_BLOCKS.HASH_MISMATCH };
  return { ok: true };
}

/* ---------- results and errors ---------- */

export function boxesOf(result: SyncResult): SyncBox[] {
  return 'boxes' in result ? result.boxes : [];
}

export function locationsOf(result: SyncResult): SyncLocation[] {
  return 'locations' in result ? result.locations : [];
}

export const SYNC_ISSUES = {
  STALE: 'stale',
  UNAVAILABLE: 'unavailable',
  NOT_IN_BUILD: 'notInBuild',
  WORKER: 'worker',
  TIMEOUT: 'timeout',
  FAILED: 'failed',
  NO_RESULT: 'noResult',
  NO_PDF: 'noPdf',
  NO_EDITOR: 'noEditor',
  DIRTY: 'dirty',
  HASH_MISMATCH: 'hashMismatch',
  GENERIC: 'generic',
} as const;
export type SyncIssue = (typeof SYNC_ISSUES)[keyof typeof SYNC_ISSUES];

/** Suggested recovery action shown next to the message. */
export const SYNC_ACTIONS = { SAVE_AND_BUILD: 'saveAndBuild', BUILD: 'build', RETRY: 'retry' } as const;
export type SyncAction = (typeof SYNC_ACTIONS)[keyof typeof SYNC_ACTIONS];

export const SYNC_ISSUE_ACTION: Record<SyncIssue, SyncAction | null> = {
  stale: SYNC_ACTIONS.SAVE_AND_BUILD,
  dirty: SYNC_ACTIONS.SAVE_AND_BUILD,
  hashMismatch: SYNC_ACTIONS.SAVE_AND_BUILD,
  unavailable: SYNC_ACTIONS.BUILD,
  notInBuild: SYNC_ACTIONS.BUILD,
  noPdf: SYNC_ACTIONS.BUILD,
  worker: SYNC_ACTIONS.RETRY,
  timeout: SYNC_ACTIONS.RETRY,
  failed: SYNC_ACTIONS.RETRY,
  noResult: null,
  noEditor: null,
  generic: null,
};

const ISSUE_BY_CODE: Record<string, SyncIssue> = {
  SYNC_STALE: SYNC_ISSUES.STALE,
  SYNC_UNAVAILABLE: SYNC_ISSUES.UNAVAILABLE,
  SYNC_PATH_NOT_IN_BUILD: SYNC_ISSUES.NOT_IN_BUILD,
  WORKER_UNAVAILABLE: SYNC_ISSUES.WORKER,
  SYNC_TIMEOUT: SYNC_ISSUES.TIMEOUT,
  SYNC_FAILED: SYNC_ISSUES.FAILED,
  ARTIFACT_NOT_FOUND: SYNC_ISSUES.NO_PDF,
};

export function syncIssueOf(error: unknown): SyncIssue {
  if (isApiError(error)) return ISSUE_BY_CODE[error.code] ?? SYNC_ISSUES.GENERIC;
  return SYNC_ISSUES.GENERIC;
}
