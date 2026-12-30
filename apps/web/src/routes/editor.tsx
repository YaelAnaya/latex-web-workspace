import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { BuilderDialogs } from '@/features/builders/components/BuilderDialogs';
import { BUILDER_KIND, useBuilders } from '@/features/builders/use-builders';
import { BibliographyPanel } from '@/features/bibliography/components/BibliographyPanel';
import { BottomPanel } from '@/features/build/components/BottomPanel';
import { BuildDialogs } from '@/features/build/components/BuildDialogs';
import { CompileControls } from '@/features/build/components/CompileControls';
import { CompileOptionsPanel } from '@/features/build/components/CompileOptionsPanel';
import { LocationlessErrorsBanner } from '@/features/build/components/LocationlessErrorsBanner';
import { Toaster } from '@/components/app/toast/Toaster';
import { useProjectBuild } from '@/features/build/use-project-build';
import { useEditorBuildDiagnostics } from '@/features/build/use-editor-build-diagnostics';
import { DiagnosticCard } from '@/features/editor/components/DiagnosticCard';
import { ConflictBanner, LeaseBanner } from '@/features/editor/components/DocumentBanners';
import { EditorPane } from '@/features/editor/components/EditorPane';
import { ReferencesPanel } from '@/features/editor/components/ReferencesPanel';
import { EditorSessionContext } from '@/features/editor/editor-context';
import { SAVE_OUTCOMES } from '@/features/editor/lib/document-controller';
import { texlabStatus } from '@/features/editor/lib/lsp-status';
import { useProjectEditor } from '@/features/editor/use-project-editor';
import { SourceControlPanel } from '@/features/git/components/SourceControlPanel';
import { useLibrarySync } from '@/features/library/use-library-sync';
import { useProposalsBadge } from '@/features/integrations/api';
import { ProposalsPanel } from '@/features/integrations/components/ProposalsPanel';
import { OutlinePanel } from '@/features/outline/components/OutlinePanel';
import { projectQueryOptions } from '@/features/projects/api';
import { Explorer } from '@/features/projects/components/Explorer';
import { RecoveryBanner, RecoveryDialog } from '@/features/recovery/components/RecoveryDialog';
import { LEASE_STATES } from '@/features/recovery/lib/lease-manager';
import { useRecovery } from '@/features/recovery/use-recovery';
import { useProjectSession } from '@/features/recovery/use-project-session';
import { PdfPane } from '@/features/viewer/components/PdfPane';
import { ActivityRail } from '@/features/editor-shell/components/ActivityRail';
import { StatusBar } from '@/features/editor-shell/components/StatusBar';
import { ActivityStack } from '@/features/shell/status/ActivityStack';
import { COMPACT_BREAKPOINT, EditorLayout } from '@/features/editor-shell/components/EditorLayout';
import { EditorTopBar } from '@/features/editor-shell/components/EditorTopBar';
import { useEditorShortcuts } from '@/features/editor-shell/use-editor-shortcuts';
import type { Project } from '@/lib/api-contract';
import { ResearchSection } from '@/features/research/components/ResearchSection';
import { ACTIVITIES, useLayoutStore, type Activity } from '@/stores/layout-store';
import { useSelectionStore } from '@/stores/selection-store';

const route = getRouteApi('/app/projects/$projectId');

export function EditorPage() {
  const { projectId } = route.useParams();
  const { data: project } = useSuspenseQuery(projectQueryOptions(projectId));
  // Keyed: switching project tears down the editor session (and releases the lease later).
  return <ProjectEditorScreen key={project.id} project={project} />;
}

function useNotice() {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice] as const;
}

function ProjectEditorScreen({ project }: { project: Project }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useNotice();

  /* ----- editor services: CodeMirror owns text; ProjectEditor owns tabs, saves, LSP, lease, drafts ----- */
  const docs = useProjectEditor(project, setNotice);
  const { session, projectEditor, documents } = docs;
  const commands = projectEditor.commands;
  const { restored } = useProjectSession(project.id, projectEditor);
  useLibrarySync(project.id, projectEditor);
  useEditorBuildDiagnostics(project.id, projectEditor.diagnostics);
  const recovery = useRecovery({
    projectId: project.id,
    projectEditor,
    drafts: docs.services.drafts,
    ready: restored && docs.lease.state !== LEASE_STATES.IDLE && docs.lease.state !== LEASE_STATES.ACQUIRING,
    ownGeneration: docs.lease.generation,
  });

  // Mirror the active path for status bar / explorer highlight (selection state only).
  useEffect(() => {
    const setActive = useSelectionStore.getState().setActive;
    const sync = () => setActive(session.getActivePath());
    sync();
    const unsubscribe = session.subscribe(sync);
    return () => {
      unsubscribe();
      setActive(null);
    };
  }, [session]);

  /* ----- save (If-Match CAS; 412/409 handled by the document controller) ----- */
  const [pendingMixedSave, setPendingMixedSave] = useState<string | null>(null);
  const [pendingClose, setPendingClose] = useState<string | null>(null);

  const saveTab = async (path: string, confirmed = false) => {
    const outcome = await documents.save(path, { confirmedMixedEol: confirmed });
    if (outcome === SAVE_OUTCOMES.NEEDS_CONFIRMATION) setPendingMixedSave(path);
  };
  const saveActive = () => {
    const active = session.getActivePath();
    if (active) void saveTab(active);
  };
  /** Saves specific buffers (rename-with-dirty-tabs); resolves the paths that did not save. */
  const saveBuffers = async (paths: string[]) => {
    const failed: string[] = [];
    for (const path of paths) {
      const outcome = await documents.save(path, { quiet: true });
      if (outcome !== SAVE_OUTCOMES.SAVED && outcome !== SAVE_OUTCOMES.CLEAN) failed.push(path);
    }
    return failed;
  };
  const saveAll = async () => {
    const failed = await documents.saveAll();
    const mixed = failed.find((path) => session.buildSaveRequest(path)?.requiresConfirmation);
    if (mixed) setPendingMixedSave(mixed);
  };

  /* ----- visual builders (FR-13/15) ----- */
  const builders = useBuilders(session);
  const openEquationBuilder = () => builders.open(BUILDER_KIND.EQUATION);
  const openTableBuilder = () => builders.open(BUILDER_KIND.TABLE);

  /* ----- build / PDF / SyncTeX (features/build + features/viewer) ----- */
  const buildUi = useProjectBuild({ project, session, saveAll, notify: setNotice });
  const build = buildUi.build.requestBuild;
  const forwardSync = buildUi.sync.forwardSync;

  /* ----- layout ----- */
  const sidebarVisible = useLayoutStore((s) => s.sidebarVisible);
  const activity = useLayoutStore((s) => s.activity);
  // Pending agent proposals: live via `proposal.changed`, shown as a badge on the rail.
  const pendingProposals = useProposalsBadge(project.id);
  const selectActivity = useLayoutStore((s) => s.selectActivity);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const togglePanel = useLayoutStore((s) => s.togglePanel);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const compact = windowWidth - 44 < COMPACT_BREAKPOINT + 120;
  // In compact mode the sidebar is an overlay that starts closed.
  const [compactSidebarOpen, setCompactSidebarOpen] = useState(false);
  const sidebarOpen = compact ? compactSidebarOpen : sidebarVisible;
  const onToggleSidebar = () => (compact ? setCompactSidebarOpen((v) => !v) : toggleSidebar());
  const onSelectActivity = (next: Activity) => {
    if (compact) {
      useLayoutStore.setState({ activity: next });
      setCompactSidebarOpen((open) => !(open && activity === next));
    } else selectActivity(next);
  };

  /** Opens (never toggles) a sidebar activity, e.g. "Cite" from the editor. */
  const showActivity = (next: Activity) => {
    if (compact) {
      useLayoutStore.setState({ activity: next });
      setCompactSidebarOpen(true);
    } else useLayoutStore.setState({ activity: next, sidebarVisible: true });
  };
  const editorTools = {
    canEdit: builders.canInsert,
    onEquation: openEquationBuilder,
    onTable: openTableBuilder,
    onCite: () => showActivity(ACTIVITIES.BIBLIOGRAPHY),
    outline: { open: sidebarOpen && activity === ACTIVITIES.OUTLINE, toggle: () => onSelectActivity(ACTIVITIES.OUTLINE) },
  };

  // ⌃1–⌃4: layout presets (Escribir, Enfoque, Depurar, Leer).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const preset = (['write', 'focus', 'debug', 'read'] as const)[Number(e.key) - 1];
      if (!preset) return;
      e.preventDefault();
      useLayoutStore.getState().applyPreset(preset);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ----- open files ----- */
  const openFile = (path: string) => void documents.open(path);

  const requestClose = async (path: string) => {
    if (session.close(path)) return;
    // With automatic saving there is nothing to ask unless the save does not go through.
    if (project.settings.autoSave) await documents.save(path, { quiet: true });
    if (!session.close(path)) setPendingClose(path);
  };

  useLayoutEffect(() => {
    commands.set({
      save: saveActive,
      saveAll,
      build,
      forwardSync,
      insertEquation: openEquationBuilder,
      insertTable: openTableBuilder,
    });
  });

  useEditorShortcuts({
    save: saveActive,
    saveAll,
    build,
    forwardSync,
    toggleSidebar: onToggleSidebar,
    togglePanel,
    insertEquation: openEquationBuilder,
    insertTable: openTableBuilder,
  });

  const sidebar =
    activity === ACTIVITIES.EXPLORER ? (
      <Explorer
        projectId={project.id}
        onOpenFile={openFile}
        notify={setNotice}
        readOnly={docs.editorReadOnly}
        getLeaseGeneration={() => docs.services.lease.generation}
        onCloseTabs={(paths) => paths.forEach((p) => session.close(p, true))}
        onSaveBuffers={saveBuffers}
      />
    ) : activity === ACTIVITIES.OUTLINE ? (
      <OutlinePanel projectEditor={projectEditor} />
    ) : activity === ACTIVITIES.BIBLIOGRAPHY ? (
      <BibliographyPanel projectId={project.id} />
    ) : activity === ACTIVITIES.PROPOSALS ? (
      <ProposalsPanel projectId={project.id} research={<ResearchSection projectId={project.id} />} />
    ) : (
      <SourceControlPanel projectId={project.id} />
    );

  const nameOf = (path: string | null) => (path ? path.slice(path.lastIndexOf('/') + 1) : '');

  return (
    <EditorSessionContext value={session}>
      <div className="flex h-full flex-col bg-background">
        <title>{`${project.displayName} · ${t('app.name')}`}</title>
        <EditorTopBar
          project={project}
          compact={compact}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={onToggleSidebar}
          compiler={<CompileControls controller={buildUi.build} />}
          more={<CompileOptionsPanel controller={buildUi.build} />}
        />
        <LeaseBanner lease={docs.lease} onTakeover={docs.takeover} />
        <RecoveryBanner recovery={recovery} />
        <ConflictBanner conflicts={docs.conflicts} controller={documents} session={session} />
        <LocationlessErrorsBanner projectId={project.id} />
        <main id="main" tabIndex={-1} className="relative flex min-h-0 flex-1 flex-col">
          <EditorLayout
            compact={compact}
            sidebarOpen={sidebarOpen}
            rail={<ActivityRail sidebarOpen={sidebarOpen} onSelect={onSelectActivity} badges={{ [ACTIVITIES.PROPOSALS]: pendingProposals }} />}
            sidebar={sidebar}
            editor={<EditorPane onRequestClose={(path) => void requestClose(path)} recoveryPending={recovery.pendingPaths} tools={editorTools} onForwardSync={forwardSync} />}
            pdf={<PdfPane projectId={project.id} build={buildUi.build} sync={buildUi.sync} viewerRef={buildUi.viewerRef} />}
            panel={<BottomPanel projectId={project.id} build={buildUi.build.build} dirtyPaths={buildUi.dirtyPaths} notify={setNotice} references={<ReferencesPanel projectEditor={projectEditor} />} />}
          />
          <ActivityStack />
          <DiagnosticCard projectId={project.id} rootTex={project.settings.rootTex ?? null} />
        </main>
        <StatusBar projectId={project.id} texlab={texlabStatus(docs.lsp, project.trusted)} onTexlabRetry={docs.retryLsp} dirtyPaths={buildUi.dirtyPaths} notice={notice} />
      </div>

      <Toaster />
      <BuilderDialogs controller={builders} />
      <BuildDialogs controller={buildUi.build} dirtyPaths={buildUi.dirtyPaths} />
      <RecoveryDialog recovery={recovery} readOnly={docs.editorReadOnly} />

      <AlertDialog open={pendingClose !== null} onOpenChange={(open) => !open && setPendingClose(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirm.closeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('confirm.closeDescription', { name: nameOf(pendingClose) })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (pendingClose) {
                  const version = session.getVersion(pendingClose) ?? 0;
                  session.close(pendingClose, true);
                  // Explicit discard: the recovery draft goes too.
                  void docs.services.drafts.settled(pendingClose, version, { deleteServer: true });
                }
                setPendingClose(null);
              }}
            >
              {t('confirm.closeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={pendingMixedSave !== null} onOpenChange={(open) => !open && setPendingMixedSave(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirm.mixedEolTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('confirm.mixedEolDescription', {
                name: nameOf(pendingMixedSave),
                eol: pendingMixedSave ? (session.buildSaveRequest(pendingMixedSave)?.eol ?? 'LF') : 'LF',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingMixedSave) void saveTab(pendingMixedSave, true);
                setPendingMixedSave(null);
              }}
            >
              {t('confirm.mixedEolConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </EditorSessionContext>
  );
}
