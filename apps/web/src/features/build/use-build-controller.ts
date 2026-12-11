import { isApiError } from '@latexws/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetTrust, useUpdateProjectSettings } from '@/features/projects/api';
import { useLatestArtifact } from '@/features/viewer/api';
import { EVENT_TYPES, useProjectEvents, useProjectResync } from '@/features/workspace/lib/events';
import type { Build, BuildCreateRequest, BuildStatus, LatestArtifact, Project } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { useErrorMessage } from '@/lib/use-error-message';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { buildIdempotencyKeys, buildIntent, upsertBuild, useBuilds, useCancelBuild, useStartBuild } from './api';
import { currentBuild, deriveBuildStatus, isTerminalStatus, type BuildStatusView } from './lib/build-state';

export const BUILD_DIALOGS = { SAVE_FIRST: 'saveFirst', TRUST: 'trust', ROOT: 'root' } as const;
export type BuildDialog = (typeof BUILD_DIALOGS)[keyof typeof BUILD_DIALOGS];

export interface BuildControllerOptions {
  project: Project;
  /** Paths with unsaved buffers (editor dirty state). */
  dirtyPaths: readonly string[];
  /** Saves every dirty buffer; resolves true when all of them were written. */
  saveAll: () => Promise<boolean>;
  notify: (message: string) => void;
}

export interface BuildController {
  project: Project;
  build: Build | null;
  status: BuildStatusView;
  latest: LatestArtifact | null | undefined;
  latestLoading: boolean;
  starting: boolean;
  canceling: boolean;
  dialog: BuildDialog | null;
  closeDialog: () => void;
  /** Manual build entry point (toolbar, Mod+Enter, PDF CTAs): offers "save all" first when needed. */
  requestBuild: () => void;
  /** Save every buffer, then build (save-first dialog, SyncTeX "Save and build"). */
  saveAllAndBuild: () => Promise<void>;
  /** Build what is on disk; the PDF is labelled stale if buffers are dirty. */
  buildSavedOnly: () => void;
  cancel: () => void;
  trustAndBuild: () => Promise<void>;
  setRootAndBuild: (rootTex: string) => Promise<void>;
  setAutoBuild: (enabled: boolean) => void;
  autoBuildPending: boolean;
  /** Effective auto-build value (optimistic while the PATCH is in flight). */
  autoBuild: boolean;
}

const ROOT_CODES = new Set(['ROOT_TEX_REQUIRED', 'ROOT_TEX_INVALID']);

export function useBuildController({ project, dirtyPaths, saveAll, notify }: BuildControllerOptions): BuildController {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const projectId = project.id;
  const keys = queryKeys.project(projectId);

  const builds = useBuilds(projectId);
  const latest = useLatestArtifact(projectId);
  const startBuild = useStartBuild(projectId);
  const cancelBuild = useCancelBuild(projectId);
  const setTrust = useSetTrust(projectId);
  const updateSettings = useUpdateProjectSettings(projectId);
  const [dialog, setDialog] = useState<BuildDialog | null>(null);

  const build = currentBuild(builds.data?.items);
  const status = deriveBuildStatus({
    build,
    artifact: latest.data ?? null,
    dirtyCount: dirtyPaths.length,
    workerAvailable: builds.data?.worker.available,
  });

  /* ----- keep builds / PDF / diagnostics in sync: events first, polling fallback ----- */

  const refreshAfterBuild = () => {
    void queryClient.invalidateQueries({ queryKey: keys.latestArtifact() });
    void queryClient.invalidateQueries({ queryKey: keys.diagnostics('build') });
  };

  useProjectEvents(
    projectId,
    [EVENT_TYPES.BUILD_STATUS, EVENT_TYPES.ARTIFACT_READY, EVENT_TYPES.DIAGNOSTICS_UPDATED, EVENT_TYPES.PROJECT_CHANGED, EVENT_TYPES.DOCUMENT_CHANGED],
    (event) => {
      const data = event.data;
      switch (event.type) {
        case EVENT_TYPES.BUILD_STATUS: {
          const id = typeof data.buildId === 'string' ? data.buildId : null;
          const known = id ? builds.data?.items.find((b) => b.id === id) : undefined;
          if (known && typeof data.status === 'string') {
            upsertBuild(queryClient, projectId, { ...known, status: data.status as BuildStatus, artifactId: (data.artifactId as string | undefined) ?? known.artifactId ?? null, errorCode: (data.errorCode as string | undefined) ?? known.errorCode ?? null });
          }
          void queryClient.invalidateQueries({ queryKey: keys.builds() });
          return;
        }
        case EVENT_TYPES.ARTIFACT_READY:
          void queryClient.invalidateQueries({ queryKey: keys.latestArtifact() });
          return;
        case EVENT_TYPES.DIAGNOSTICS_UPDATED:
          if (data.source === 'build') void queryClient.invalidateQueries({ queryKey: keys.diagnostics('build') });
          return;
        case EVENT_TYPES.PROJECT_CHANGED:
          void queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(projectId), exact: true });
          return;
        case EVENT_TYPES.DOCUMENT_CHANGED:
          // A save changes PDF staleness and the `stale` flag of build diagnostics.
          void queryClient.invalidateQueries({ queryKey: keys.latestArtifact() });
          void queryClient.invalidateQueries({ queryKey: keys.diagnostics('build') });
          return;
        default:
          return;
      }
    },
  );

  useProjectResync(projectId, () => {
    void queryClient.invalidateQueries({ queryKey: keys.builds() });
    refreshAfterBuild();
  });

  // Fallback without events: when the build we watch turns terminal, refetch PDF + diagnostics.
  const watched = useRef<{ id: string; terminal: boolean } | null>(null);
  const onBuildFinished = useEffectEvent(refreshAfterBuild);
  const buildId = build?.id;
  const buildStatus = build?.status;
  useEffect(() => {
    if (!buildId || !buildStatus) return;
    const terminal = isTerminalStatus(buildStatus);
    const previous = watched.current;
    watched.current = { id: buildId, terminal };
    if (previous && previous.id === buildId && !previous.terminal && terminal) onBuildFinished();
  }, [buildId, buildStatus]);

  /* ----- actions ----- */

  const start = (request: BuildCreateRequest) => {
    const intent = buildIntent(projectId, request);
    const idempotencyKey = buildIdempotencyKeys.keyFor(intent);
    useLayoutStore.getState().showPanelTab(PANEL_TABS.BUILD_LOG);
    startBuild.mutate(
      { ...request, idempotencyKey },
      {
        onSuccess: (created) => {
          if (created.coalesced) notify(t('build.notices.coalesced'));
          if (builds.data && !builds.data.worker.available) notify(t('build.notices.workerDown'));
        },
        onError: (error) => {
          if (!isApiError(error)) return notify(errorMessage(error));
          if (error.code === 'PROJECT_NOT_TRUSTED') return setDialog(BUILD_DIALOGS.TRUST);
          if (ROOT_CODES.has(error.code)) return setDialog(BUILD_DIALOGS.ROOT);
          if (error.code === 'DIRTY_DOCUMENT') return setDialog(BUILD_DIALOGS.SAVE_FIRST);
          if (error.code === 'BUILD_ALREADY_QUEUED') return notify(t('build.notices.alreadyQueued'));
          notify(errorMessage(error));
        },
      },
    );
  };

  const requestBuild = () => {
    if (startBuild.isPending) return;
    if (!project.trusted) return setDialog(BUILD_DIALOGS.TRUST);
    if (!project.settings.rootTex) return setDialog(BUILD_DIALOGS.ROOT);
    if (dirtyPaths.length > 0) return setDialog(BUILD_DIALOGS.SAVE_FIRST);
    start({ savedOnly: false });
  };

  const saveAllAndBuild = async () => {
    setDialog(null);
    const saved = await saveAll();
    if (!saved) {
      notify(t('build.notices.saveFailed'));
      return;
    }
    if (!project.trusted) return setDialog(BUILD_DIALOGS.TRUST);
    start({ savedOnly: false });
  };

  const buildSavedOnly = () => {
    setDialog(null);
    start({ savedOnly: true });
  };

  const cancel = () => {
    if (!build || !status.canCancel) return;
    cancelBuild.mutate(build.id, { onError: (error) => notify(errorMessage(error)) });
  };

  const trustAndBuild = async () => {
    try {
      await setTrust.mutateAsync(true);
    } catch (error) {
      notify(errorMessage(error));
      return;
    }
    setDialog(null);
    if (!project.settings.rootTex) return setDialog(BUILD_DIALOGS.ROOT);
    if (dirtyPaths.length > 0) return setDialog(BUILD_DIALOGS.SAVE_FIRST);
    start({ savedOnly: false });
  };

  const setRootAndBuild = async (rootTex: string) => {
    try {
      await updateSettings.mutateAsync({ rootTex });
    } catch (error) {
      notify(errorMessage(error));
      return;
    }
    setDialog(null);
    if (dirtyPaths.length > 0) return setDialog(BUILD_DIALOGS.SAVE_FIRST);
    start({ savedOnly: false });
  };

  const setAutoBuild = (enabled: boolean) =>
    updateSettings.mutate(
      { autoBuild: enabled },
      {
        onSuccess: () => notify(enabled ? t('build.notices.autoOn') : t('build.notices.autoOff')),
        onError: (error) => notify(errorMessage(error)),
      },
    );

  const pendingAuto = updateSettings.isPending ? updateSettings.variables?.autoBuild : undefined;

  return {
    project,
    build,
    status,
    latest: latest.data,
    latestLoading: latest.isPending,
    starting: startBuild.isPending,
    canceling: cancelBuild.isPending,
    dialog,
    closeDialog: () => setDialog(null),
    requestBuild,
    saveAllAndBuild,
    buildSavedOnly,
    cancel,
    trustAndBuild,
    setRootAndBuild,
    setAutoBuild,
    autoBuildPending: updateSettings.isPending,
    autoBuild: typeof pendingAuto === 'boolean' ? pendingAuto : project.settings.autoBuild,
  };
}
