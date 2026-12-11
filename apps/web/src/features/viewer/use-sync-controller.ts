import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { revealLocation } from '@/features/editor/editor-context';
import type { EditorSession } from '@/features/editor/lib/editor-session';
import type { LatestArtifact, SyncBox, SyncRequest } from '@/lib/api-contract';
import { COMPACT_VIEWS, useLayoutStore } from '@/stores/layout-store';
import { fetchDiskHash, useSyncRequest } from './api';
import type { PdfViewerHandle } from './components/PdfViewer';
import type { PdfPagePoint } from './lib/coordinates';
import {
  boxesOf,
  checkInverseTarget,
  FORWARD_BLOCKS,
  inverseRequestFromPoint,
  locationsOf,
  planForwardSync,
  SYNC_ISSUES,
  syncIssueOf,
  type SyncIssue,
  type TargetBuffer,
} from './lib/sync';

/** How long forward-sync boxes stay (the CSS fade ends slightly earlier). */
const HIGHLIGHT_MS = 3000;

export interface SyncIssueState {
  issue: SyncIssue;
  /** The request to repeat for the "Retry" action. */
  retry: SyncRequest | null;
}

export interface SyncController {
  highlights: readonly SyncBox[];
  highlightKey: number;
  pending: boolean;
  issue: SyncIssueState | null;
  dismissIssue: () => void;
  retry: () => void;
  forwardSync: () => void;
  inverseSync: (point: PdfPagePoint) => void;
}

export interface SyncControllerOptions {
  projectId: string;
  latest: LatestArtifact | null | undefined;
  session: EditorSession;
  viewerRef: React.RefObject<PdfViewerHandle | null>;
  notify: (message: string) => void;
}

/**
 * SyncTeX in both directions (FR-08). Every path that could show a location
 * from another revision stops with a message and a recovery action instead
 * of jumping (TRD §6: "never jump misleadingly").
 */
export function useSyncController({ projectId, latest, session, viewerRef, notify }: SyncControllerOptions): SyncController {
  const { t } = useTranslation();
  const sync = useSyncRequest(projectId);
  const [highlights, setHighlights] = useState<readonly SyncBox[]>([]);
  const [highlightKey, setHighlightKey] = useState(0);
  const [issue, setIssue] = useState<SyncIssueState | null>(null);
  const clearTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(clearTimer.current), []);

  const artifact = latest?.artifact ?? null;

  const showBoxes = (boxes: SyncBox[]) => {
    const first = boxes[0];
    if (!first) return setIssue({ issue: SYNC_ISSUES.NO_RESULT, retry: null });
    const layout = useLayoutStore.getState();
    if (!layout.pdfVisible) layout.togglePdf();
    layout.setCompactView(COMPACT_VIEWS.PDF);
    setHighlights(boxes);
    setHighlightKey((k) => k + 1);
    void viewerRef.current?.revealBox(first);
    window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(() => setHighlights([]), HIGHLIGHT_MS);
  };

  /** Revision of `path` as the editor sees it: open buffer, else the file on disk. */
  const targetBuffer = async (path: string): Promise<TargetBuffer> => {
    if (session.has(path)) return { dirty: session.isDirty(path), baseHash: session.getBaseHash(path) ?? '' };
    return { dirty: false, baseHash: await fetchDiskHash(projectId, path) };
  };

  const send = (request: SyncRequest) => {
    if (!artifact) return setIssue({ issue: SYNC_ISSUES.NO_PDF, retry: null });
    if (!artifact.hasSynctex) return setIssue({ issue: SYNC_ISSUES.UNAVAILABLE, retry: null });
    setIssue(null);
    sync.mutate(
      { artifactId: artifact.id, request },
      {
        onSuccess: async (result) => {
          if (request.direction === 'forward') return showBoxes(boxesOf(result));
          const location = locationsOf(result)[0];
          if (!location) return setIssue({ issue: SYNC_ISSUES.NO_RESULT, retry: null });
          let target: TargetBuffer;
          try {
            target = await targetBuffer(location.path);
          } catch {
            return setIssue({ issue: SYNC_ISSUES.GENERIC, retry: request });
          }
          const verdict = checkInverseTarget(location, target);
          if (!verdict.ok) return setIssue({ issue: verdict.reason === 'dirty' ? SYNC_ISSUES.DIRTY : SYNC_ISSUES.HASH_MISMATCH, retry: null });
          const range = { start: location.position, end: location.position };
          const layout = useLayoutStore.getState();
          layout.setCompactView(COMPACT_VIEWS.EDITOR);
          const ok = await revealLocation({ path: location.path, range });
          if (!ok) notify(t('build.problems.revealFailed', { path: location.path }));
        },
        onError: (error) => setIssue({ issue: syncIssueOf(error), retry: request }),
      },
    );
  };

  const forwardSync = () => {
    const path = session.getActivePath();
    const state = path ? session.getState(path) : null;
    if (!path || !state) return setIssue({ issue: SYNC_ISSUES.NO_EDITOR, retry: null });
    const plan = planForwardSync({
      path,
      doc: state.doc,
      offset: state.selection.main.head,
      baseHash: session.getBaseHash(path) ?? '',
      dirty: session.isDirty(path),
    });
    if (!plan.ok) return setIssue({ issue: plan.reason === FORWARD_BLOCKS.DIRTY ? SYNC_ISSUES.DIRTY : SYNC_ISSUES.GENERIC, retry: null });
    send(plan.request);
  };

  return {
    highlights,
    highlightKey,
    pending: sync.isPending,
    issue,
    dismissIssue: () => setIssue(null),
    retry: () => {
      const request = issue?.retry;
      if (request) send(request);
    },
    forwardSync,
    inverseSync: (point) => send(inverseRequestFromPoint(point)),
  };
}
