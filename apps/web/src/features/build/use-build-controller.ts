import { isApiError } from '@latexws/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetTrust, useUpdateProjectSettings } from '@/features/projects/api';
import { useLatestArtifact } from '@/features/viewer/api';
import { EVENT_TYPES, useProjectEvents, useProjectResync } from '@/features/editor-shell/lib/events';
import type { Build, BuildCreateRequest, BuildStatus, LatestArtifact, Project } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { useErrorMessage } from '@/lib/use-error-message';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { toast, type ToastInput, type ToastTone } from '@/components/app/toast/toast-store';
import { buildDiagnosticsQueryOptions, buildsQueryOptions, buildIdempotencyKeys, buildIntent, upsertBuild, useBuilds, useCancelBuild, useStartBuild } from './api';
import { BUILD_PHASES, currentBuild, deriveBuildStatus, isTerminalStatus, phaseOf, type BuildStatusView } from './lib/build-state';

/** Wall time of a finished build in seconds, or null when the timestamps are missing. */
function buildSeconds(build: Build): number | null {
  if (!build.startedAt || !build.finishedAt) return null;
  const ms = Date.parse(build.finishedAt) - Date.parse(build.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
}

export const BUILD_DIALOGS = { SAVE_FIRST: 'saveFirst', TRUST: 'trust', ROOT: 'root' } as const;
export type BuildDialog = (typeof BUILD_DIALOGS)[keyof typeof BUILD_DIALOGS];

export interface BuildControllerOptions {
  project: Project;
  /** Paths with unsaved buffers (editor dirty state). */
  dirtyPaths: readonly string[];
  /** Saves every dirty buffer; resolves true when all of them were written. */
  saveAll: () => Promise<boolean>;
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

export function useBuildController({ project, dirtyPaths, saveAll }: BuildControllerOptions): BuildController {
  const { t, i18n } = useTranslation();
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

  /* ----- messages: every build notice and outcome is a toast (success / warning / error / info) ----- */

  const notify = (tone: ToastTone, title: string, extra?: Pick<ToastInput, 'description' | 'action' | 'key'>) => toast({ tone, title, scope: project.displayName, ...extra });
  const viewProblems = { label: t('build.pdf.viewProblems'), run: () => useLayoutStore.getState().showPanelTab(PANEL_TABS.PROBLEMS) };

  /** Announces a build that just finished; warnings come from the fresh build diagnostics. */
  const announce = async (finished: Build) => {
    const key = 'build';
    switch (phaseOf(finished)) {
      case BUILD_PHASES.FAILED:
      case BUILD_PHASES.INTERRUPTED:
        notify('error', t(`build.phase.${phaseOf(finished)}`), {
          key,
          description: finished.errorMessage ?? (latest.data ? t('build.pdf.failedKept') : t('build.pdf.failedNoPdf')),
          action: viewProblems,
        });
        return;
      case BUILD_PHASES.CANCELED:
        notify('info', t('build.phase.canceled'), { key });
        return;
      case BUILD_PHASES.SUCCEEDED: {
        // `build.status` events carry no timestamps or warnings: read both fresh.
        const [list, diagnostics] = await Promise.all([
          queryClient.fetchQuery({ ...buildsQueryOptions(projectId), staleTime: 0 }).catch(() => null),
          queryClient.fetchQuery({ ...buildDiagnosticsQueryOptions(projectId), staleTime: 0 }).catch(() => null),
        ]);
        const warnings = diagnostics?.items.filter((d) => d.severity === 'warning').length ?? 0;
        const seconds = buildSeconds(list?.items.find((b) => b.id === finished.id) ?? finished);
        const duration = seconds === null ? undefined : t('build.toasts.duration', { seconds: seconds.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
        if (warnings > 0) notify('warning', t('build.toasts.builtWithWarnings', { count: warnings }), { key, description: duration, action: { ...viewProblems, label: t('build.toasts.viewWarnings') } });
        else notify('success', t('build.toasts.built'), { key, description: duration });
        return;
      }
      default:
        return;
    }
  };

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
  // Only builds seen running here are announced (never ones that finished before the page opened).
  const watched = useRef<{ id: string; terminal: boolean } | null>(null);
  const onBuildFinished = useEffectEvent(() => {
    refreshAfterBuild();
    if (build) void announce(build);
  });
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
          if (created.coalesced) notify('info', t('build.notices.coalesced'));
          if (builds.data && !builds.data.worker.available) notify('warning', t('build.notices.workerDown'));
        },
        onError: (error) => {
          if (!isApiError(error)) return notify('error', errorMessage(error));
          if (error.code === 'PROJECT_NOT_TRUSTED') return setDialog(BUILD_DIALOGS.TRUST);
          if (ROOT_CODES.has(error.code)) return setDialog(BUILD_DIALOGS.ROOT);
          if (error.code === 'DIRTY_DOCUMENT') return setDialog(BUILD_DIALOGS.SAVE_FIRST);
          if (error.code === 'BUILD_ALREADY_QUEUED') return notify('warning', t('build.notices.alreadyQueued'));
          notify('error', errorMessage(error));
        },
      },
    );
  };

  /** Unsaved buffers: ask what to do, or just save them when the project saves automatically. */
  const saveFirst = () => {
    if (project.settings.autoSave) void saveAllAndBuild();
    else setDialog(BUILD_DIALOGS.SAVE_FIRST);
  };

  const requestBuild = () => {
    if (startBuild.isPending) return;
    if (!project.trusted) return setDialog(BUILD_DIALOGS.TRUST);
    if (!project.settings.rootTex) return setDialog(BUILD_DIALOGS.ROOT);
    if (dirtyPaths.length > 0) return saveFirst();
    start({ savedOnly: false });
  };

  const saveAllAndBuild = async () => {
    setDialog(null);
    const saved = await saveAll();
    if (!saved) {
      notify('error', t('build.notices.saveFailed'));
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
    cancelBuild.mutate(build.id, { onError: (error) => notify('error', errorMessage(error)) });
  };

  const trustAndBuild = async () => {
    try {
      await setTrust.mutateAsync(true);
    } catch (error) {
      notify('error', errorMessage(error));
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
      notify('error', errorMessage(error));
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
        onSuccess: () =>
          notify('info', enabled ? t('build.notices.autoOn') : t('build.notices.autoOff'), {
            key: 'auto-build',
            description: enabled ? (project.trusted ? t('build.toolbar.autoOnHint') : t('build.toolbar.autoUntrusted')) : undefined,
          }),
        onError: (error) => notify('error', errorMessage(error), { key: 'auto-build' }),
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
