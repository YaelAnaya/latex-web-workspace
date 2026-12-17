import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { EVENT_TYPES, getEventsManager, useEventsConnection, useProjectEvents, useProjectResync, CONNECTION_STATES, type DocumentChangedData } from '@/features/editor-shell/lib/events';
import { createLeaseApi, deleteDraft, putDraft } from '@/features/recovery/api';
import { DraftPersister } from '@/features/recovery/lib/draft-persister';
import { LeaseManager, LEASE_STATES, type LeaseSnapshot } from '@/features/recovery/lib/lease-manager';
import { localDraftStore } from '@/features/recovery/lib/local-drafts';
import type { Project } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { useErrorMessage } from '@/lib/use-error-message';
import { CONNECTION, useConnectionStore } from '@/stores/connection-store';
import { PANEL_TABS, useLayoutStore } from '@/stores/layout-store';
import { fetchDocument, saveDocument } from './api';
import { registerRevealHandler } from './editor-context';
import { NOTICES, type Notice } from './lib/document-controller';
import { EditorWorkspace } from './lib/editor-workspace';
import { LSP_CONNECTION, type LspClientSnapshot } from './lib/lsp-client';

/**
 * Binds the per-project editor services to React and the backend:
 * lease lifecycle (read-only on LEASE_HELD/LOST), draft persistence with an
 * IndexedDB fallback, the project events stream (external changes, file
 * events, lease changes, resync) and the LSP client (trusted projects only).
 */

export interface WorkspaceServices {
  workspace: EditorWorkspace;
  lease: LeaseManager;
  drafts: DraftPersister;
  /** Installs the notice sink (status bar); returns an uninstaller. */
  setNoticeSink: (sink: (notice: Notice) => void) => () => void;
}

function createServices(projectId: string): WorkspaceServices {
  let sink: ((notice: Notice) => void) | null = null;
  let lease: LeaseManager | null = null;
  const workspace = new EditorWorkspace({
    projectId,
    fetchDocument: (path) => fetchDocument(projectId, path),
    saveDocument: (input) => saveDocument(projectId, input),
    getLeaseGeneration: () => lease?.generation ?? null,
    notify: (notice) => sink?.(notice),
  });
  lease = new LeaseManager({ api: createLeaseApi(projectId), getDirtyPaths: () => workspace.session.dirtyPaths() });
  const leaseRef = lease;
  const drafts = new DraftPersister({
    projectId,
    put: (body) => putDraft(projectId, body),
    remove: (draft) => deleteDraft(projectId, draft),
    local: localDraftStore(),
    getGeneration: () => leaseRef.generation,
  });
  workspace.onShowReferences = () => useLayoutStore.getState().showPanelTab(PANEL_TABS.REFERENCES);
  workspace.onSaved = (path, version) => void drafts.settled(path, version);
  workspace.onDiscarded = (path, version) => void drafts.settled(path, version, { deleteServer: true });
  workspace.onLeaseError = () => void leaseRef.renew();
  const setNoticeSink = (next: (notice: Notice) => void) => {
    sink = next;
    return () => {
      if (sink === next) sink = null;
    };
  };
  return { workspace, lease, drafts, setNoticeSink };
}

/** Translates controller notices for the status bar. */
export function useNoticeText() {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  return (notice: Notice): string => {
    const name = notice.path ? notice.path.slice(notice.path.lastIndexOf('/') + 1) : '';
    switch (notice.kind) {
      case NOTICES.ERROR:
        return errorMessage(notice.error);
      case NOTICES.SAVED:
        return notice.path ? t('docs.notices.savedOne', { name }) : t('docs.notices.saved');
      default:
        return t(`docs.notices.${notice.kind}`, { name });
    }
  };
}

export function useEditorWorkspace(project: Project, onNotice: (message: string) => void) {
  const queryClient = useQueryClient();
  const [services] = useState(() => createServices(project.id));
  const { workspace, lease, drafts } = services;
  const { session, documents } = workspace;
  const noticeText = useNoticeText();

  // Notices → status bar (latest handler, no resubscription).
  const emitNotice = useEffectEvent((notice: Notice) => onNotice(noticeText(notice)));
  useLayoutEffect(() => services.setNoticeSink((notice) => emitNotice(notice)), [services]);

  /* ----- session listeners, LSP, reveal ----- */
  useEffect(() => workspace.start(), [workspace]);

  useEffect(() => {
    if (project.trusted) workspace.enableLsp();
    else workspace.disableLsp();
  }, [workspace, project.trusted]);

  useEffect(
    () =>
      registerRevealHandler((location, options) => {
        const reveal: { focus?: boolean; record?: boolean } = {};
        if (options.focus !== undefined) reveal.focus = options.focus;
        if (options.record !== undefined) reveal.record = options.record;
        return workspace.reveal(location, reveal);
      }),
    [workspace],
  );

  /* ----- lease ----- */
  const leaseSnapshot: LeaseSnapshot = useSyncExternalStore(lease.subscribe, lease.getSnapshot, lease.getSnapshot);
  useEffect(() => {
    void lease.start();
    const onPageHide = () => {
      void drafts.flush();
      lease.releaseOnUnload();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void lease.start();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      void drafts.flush();
      lease.stopSoon();
    };
  }, [lease, drafts]);

  // Read-only while another tab edits (held elsewhere / lost). Buffers stay intact.
  useEffect(() => {
    session.setReadOnly(leaseSnapshot.state === LEASE_STATES.HELD_ELSEWHERE || leaseSnapshot.state === LEASE_STATES.LOST);
  }, [session, leaseSnapshot.state]);

  // Once we hold the lease, push any offline (IndexedDB) drafts of this session.
  useEffect(() => {
    if (leaseSnapshot.state === LEASE_STATES.HELD && !leaseSnapshot.offline) void drafts.flushLocal();
  }, [drafts, leaseSnapshot.state, leaseSnapshot.offline]);

  /* ----- drafts + dirty paths ----- */
  useEffect(() => {
    const off = session.addDocumentListener({
      changed: (path) => {
        if (session.isDirty(path)) {
          drafts.schedule(path, () => {
            if (!session.has(path) || !session.isDirty(path)) return null;
            const format = session.getFormat(path)!;
            return {
              path,
              text: session.getText(path) ?? '',
              baseHash: session.getBaseHash(path) || null,
              eol: format.eol,
              bom: format.bom,
              bufferVersion: session.getVersion(path) ?? 0,
            };
          });
        } else {
          // Back to the disk content without a save: the draft is obsolete.
          void drafts.settled(path, session.getVersion(path) ?? 0, { deleteServer: true });
        }
      },
      renamed: (from) => drafts.cancel(from),
    });
    const offTabs = session.subscribe(() => lease.dirtyPathsChanged());
    return () => {
      off();
      offTabs();
    };
  }, [session, drafts, lease]);

  /* ----- events stream ----- */
  const projectKey = ['projects', project.id] as const;
  const invalidateFiles = () => void queryClient.invalidateQueries({ queryKey: [...projectKey, 'files'] });

  useProjectEvents(
    project.id,
    [EVENT_TYPES.DOCUMENT_CHANGED, EVENT_TYPES.FILE_CREATED, EVENT_TYPES.FILE_DELETED, EVENT_TYPES.FILE_RENAMED, EVENT_TYPES.LEASE_CHANGED, EVENT_TYPES.PROJECT_CHANGED],
    (event) => {
      const data = event.data as Record<string, unknown>;
      const str = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : null);
      switch (event.type) {
        case EVENT_TYPES.DOCUMENT_CHANGED: {
          const change = data as unknown as DocumentChangedData;
          void documents.handleExternalChange({ path: change.path, diskHash: change.diskHash ?? null, origin: change.origin ?? null });
          return;
        }
        case EVENT_TYPES.FILE_CREATED: {
          invalidateFiles();
          const path = str('path');
          // A file re-created under an open (dirty or clean) tab.
          if (path && session.has(path)) void documents.handleExternalChange({ path, diskHash: str('diskHash'), origin: str('origin') });
          return;
        }
        case EVENT_TYPES.FILE_DELETED: {
          invalidateFiles();
          const path = str('path');
          if (path) {
            documents.handleDeleted(path, str('origin'));
            workspace.history.rename(path, null);
          }
          return;
        }
        case EVENT_TYPES.FILE_RENAMED: {
          invalidateFiles();
          const from = str('from');
          const to = str('to');
          if (from && to) documents.handleRenamed(from, to);
          return;
        }
        case EVENT_TYPES.LEASE_CHANGED:
          lease.handleLeaseEvent(data);
          return;
        case EVENT_TYPES.PROJECT_CHANGED:
          void queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(project.id), exact: true });
          return;
      }
    },
  );

  // Gap / epoch change / resync_required: refetch everything and re-verify open buffers.
  const reconcileOpenDocuments = async () => {
    for (const path of session.paths()) {
      try {
        const doc = await fetchDocument(project.id, path);
        await documents.handleExternalChange({ path, diskHash: doc.diskHash, origin: null });
      } catch (error) {
        if ((error as { status?: number }).status === 404) documents.handleDeleted(path);
      }
    }
  };
  useProjectResync(project.id, () => {
    void queryClient.invalidateQueries({ queryKey: projectKey });
    void reconcileOpenDocuments();
    void lease.renew();
  });

  const events = useEventsConnection(project.id);
  // Events connection → global connection indicator; on reconnect flush offline drafts.
  useEffect(() => {
    const setStatus = useConnectionStore.getState().setStatus;
    if (events.state === CONNECTION_STATES.OPEN) setStatus(navigator.onLine === false ? CONNECTION.OFFLINE : CONNECTION.ONLINE);
    else if (events.state === CONNECTION_STATES.RECONNECTING) setStatus(navigator.onLine === false ? CONNECTION.OFFLINE : CONNECTION.RECONNECTING);
  }, [events.state]);
  useEffect(() => {
    const onOnline = () => {
      getEventsManager(project.id).reconnectNow();
      workspace.lspClient?.retry();
      void lease.renew();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [project.id, workspace, lease]);

  /* ----- LSP status ----- */
  const lspClient = useSyncExternalStore(workspace.subscribeLspClient, workspace.getLspClient, workspace.getLspClient);
  const lspStatus = useSyncExternalStore(
    lspClient ? lspClient.subscribe : noopSubscribe,
    lspClient ? lspClient.getSnapshot : nullSnapshot,
    nullSnapshot,
  );

  const controllerSnapshot = useSyncExternalStore(documents.subscribe, documents.getSnapshot, documents.getSnapshot);

  return {
    services,
    workspace,
    session,
    documents,
    lease: leaseSnapshot,
    /** Read-only because another tab holds (or took) the editing lease. */
    editorReadOnly: leaseSnapshot.state === LEASE_STATES.HELD_ELSEWHERE || leaseSnapshot.state === LEASE_STATES.LOST,
    takeover: () => lease.takeover(),
    conflicts: controllerSnapshot.conflicts,
    saving: controllerSnapshot.saving,
    lsp: lspStatus,
    retryLsp: () => lspClient?.retry(),
    events,
  };
}

const noopSubscribe = () => () => {};
const NULL_LSP: LspClientSnapshot | null = null;
const nullSnapshot = () => NULL_LSP;

export { LSP_CONNECTION };
export type EditorWorkspaceBinding = ReturnType<typeof useEditorWorkspace>;
