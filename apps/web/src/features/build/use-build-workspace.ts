import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useSyncExternalStore } from 'react';
import type { EditorSession } from '@/features/editor/lib/editor-session';
import type { PdfViewerHandle } from '@/features/viewer/components/PdfViewer';
import { useSyncController, type SyncController } from '@/features/viewer/use-sync-controller';
import type { Project } from '@/lib/api-contract';
import { useBuildController, type BuildController } from './use-build-controller';

const SAVE_WAIT = { POLL_MS: 50, TIMEOUT_MS: 20_000 } as const;

/**
 * Runs the editor's "save all" and waits until every document save of the
 * project has settled (works whether `saveAll` returns a promise or fires
 * mutations). Returns true when no buffer is left dirty.
 */
export async function saveAllAndWait(
  queryClient: QueryClient,
  projectId: string,
  saveAll: () => unknown,
  dirtyPaths: () => readonly string[],
): Promise<boolean> {
  await saveAll();
  const mutationKey = ['projects', projectId, 'document', 'save'];
  const deadline = Date.now() + SAVE_WAIT.TIMEOUT_MS;
  // Let fire-and-forget mutations register before polling.
  await new Promise((resolve) => setTimeout(resolve, 0));
  while (queryClient.isMutating({ mutationKey }) > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SAVE_WAIT.POLL_MS));
  }
  return dirtyPaths().length === 0;
}

export interface BuildWorkspaceOptions {
  project: Project;
  session: EditorSession;
  /** The workspace's save-all command. */
  saveAll: () => unknown;
  notify: (message: string) => void;
}

export interface BuildWorkspace {
  build: BuildController;
  sync: SyncController;
  dirtyPaths: readonly string[];
  viewerRef: React.RefObject<PdfViewerHandle | null>;
}

/** Everything the workspace needs for builds, PDF and SyncTeX, wired to the editor session. */
export function useBuildWorkspace({ project, session, saveAll, notify }: BuildWorkspaceOptions): BuildWorkspace {
  const queryClient = useQueryClient();
  const viewerRef = useRef<PdfViewerHandle | null>(null);
  const { tabs } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const dirtyKey = tabs
    .filter((tab) => tab.dirty)
    .map((tab) => tab.path)
    .join('\u0000');
  const dirtyPaths = useMemo(() => (dirtyKey ? dirtyKey.split('\u0000') : []), [dirtyKey]);

  const build = useBuildController({
    project,
    dirtyPaths,
    saveAll: () => saveAllAndWait(queryClient, project.id, saveAll, () => session.dirtyPaths()),
    notify,
  });
  const sync = useSyncController({ projectId: project.id, latest: build.latest, session, viewerRef, notify });
  return { build, sync, dirtyPaths, viewerRef };
}
