import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import type { ProjectEditor } from '@/features/editor/lib/project-editor';
import type { Draft, DocumentSnapshot, Eol } from '@/lib/api-contract';
import { deleteDraft, fetchDraft, listDrafts } from './api';
import { fetchDocument } from '@/features/editor/api';
import type { DraftPersister, SupersedeRef } from './lib/draft-persister';
import { localDraftStore, type LocalDraft } from './lib/local-drafts';

/**
 * Recovery of unsaved buffers from a previous session (APP_FLOW §2.5/§8, TRD §3, FR-12).
 *
 * Lists server drafts (other generations than ours) and IndexedDB drafts left
 * by earlier sessions — one row per (path, generation), so a later session's
 * copy never hides an earlier one. For each: Restore (into the buffer, dirty —
 * never to disk), Compare (disk vs draft), Discard (explicit). Cancelling
 * ("Later") keeps every draft; the banner stays until they are resolved.
 *
 * While a server draft of another session exists for a path, our own drafts
 * for it are refused (`DRAFT_RECOVERY_PENDING`) and kept in IndexedDB; the
 * persister reports the path and this hook lists that draft again. Restore
 * makes our next draft supersede it; Discard deletes it and resumes our drafts.
 */

export interface RecoverableDraft {
  /** Row identity: `${source}:${generation}:${path}`. */
  id: string;
  path: string;
  source: 'server' | 'local';
  updatedAt: string;
  baseHash: string | null;
  /** Hash currently on disk (server drafts report it; null when deleted/unknown). */
  diskHash: string | null;
  /** Draft base equals the disk revision: restoring is a plain "re-apply my edits". */
  matchesDisk: boolean | null;
  generation: string;
  bufferVersion: number;
  eol: Eol;
  bom: boolean;
  sizeBytes: number;
  /** Local drafts carry their text; server text is fetched on demand. */
  text?: string;
  /** Server draft that restoring this row replaces (same generation as the row). */
  supersedes?: SupersedeRef;
}

const rowId = (source: RecoverableDraft['source'], generation: string, path: string) => `${source}:${generation}:${path}`;

export function mergeDrafts(
  server: readonly Draft[],
  local: readonly LocalDraft[],
  ownGeneration: string | null | ReadonlySet<string>,
): RecoverableDraft[] {
  const own = (generation: string) =>
    ownGeneration === null ? false : typeof ownGeneration === 'string' ? generation === ownGeneration : ownGeneration.has(generation);
  // Key: path + generation. The same generation's server and local copies are one row (newest wins).
  const rows = new Map<string, RecoverableDraft>();
  const key = (path: string, generation: string) => `${generation}\u0000${path}`;
  const serverByPath = new Map<string, RecoverableDraft>();
  for (const d of server) {
    if (own(d.generation)) continue;
    const row: RecoverableDraft = {
      id: rowId('server', d.generation, d.path),
      path: d.path,
      source: 'server',
      updatedAt: d.updatedAt,
      baseHash: d.baseHash ?? null,
      diskHash: d.diskHash ?? null,
      matchesDisk: d.baseHash != null && d.diskHash != null ? d.baseHash === d.diskHash : d.baseHash == null && d.diskHash == null ? true : false,
      generation: d.generation,
      bufferVersion: d.bufferVersion,
      eol: d.eol as Eol,
      bom: d.bom,
      sizeBytes: d.sizeBytes,
      supersedes: { generation: d.generation, version: d.bufferVersion },
    };
    rows.set(key(d.path, d.generation), row);
    serverByPath.set(d.path, row);
  }
  for (const d of local) {
    if (own(d.generation)) continue;
    const same = rows.get(key(d.path, d.generation));
    if (same && (same.bufferVersion > d.bufferVersion || (same.bufferVersion === d.bufferVersion && same.updatedAt >= d.updatedAt))) continue;
    const disk = serverByPath.get(d.path);
    const row: RecoverableDraft = {
      id: rowId('local', d.generation, d.path),
      path: d.path,
      source: 'local',
      updatedAt: d.updatedAt,
      baseHash: d.baseHash,
      diskHash: disk?.diskHash ?? null,
      matchesDisk: disk ? disk.diskHash !== null && disk.diskHash === d.baseHash : null,
      generation: d.generation,
      bufferVersion: d.bufferVersion,
      eol: d.eol,
      bom: d.bom,
      sizeBytes: new TextEncoder().encode(d.text).length,
      text: d.text,
    };
    if (same?.supersedes) row.supersedes = same.supersedes;
    rows.set(key(d.path, d.generation), row);
  }
  return [...rows.values()].sort((a, b) => a.path.localeCompare(b.path) || a.updatedAt.localeCompare(b.updatedAt));
}

export interface CompareTarget {
  draft: RecoverableDraft;
  disk: DocumentSnapshot | null;
  draftText: string;
}

export function useRecovery(options: {
  projectId: string;
  projectEditor: ProjectEditor;
  /** The draft persister: reports recovery-pending paths, supersedes/resumes after a decision. */
  drafts: DraftPersister;
  /** Only look once the session is restored and the lease outcome is known. */
  ready: boolean;
  ownGeneration: string | null;
}) {
  const { projectId, projectEditor, drafts: persister, ready, ownGeneration } = options;
  const [drafts, setDrafts] = useState<RecoverableDraft[] | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [compare, setCompare] = useState<CompareTarget | null>(null);
  const [checked, setChecked] = useState(false);
  const pendingPaths = useSyncExternalStore(persister.subscribe, persister.getRecoveryPendingPaths, persister.getRecoveryPendingPaths);

  const load = async (isCancelled: () => boolean): Promise<RecoverableDraft[] | null> => {
    const [server, local] = await Promise.all([listDrafts(projectId).catch(() => null), localDraftStore().list(projectId)]);
    if (isCancelled()) return null;
    const own = new Set(persister.generations());
    if (ownGeneration) own.add(ownGeneration);
    const merged = mergeDrafts(server ?? [], local, own);
    // Local drafts without a known disk hash: compare with the current disk revision.
    for (const draft of merged) {
      if (draft.source !== 'local' || draft.matchesDisk !== null) continue;
      try {
        const disk = await fetchDocument(projectId, draft.path);
        draft.diskHash = disk.diskHash;
        draft.matchesDisk = draft.baseHash === disk.diskHash;
      } catch {
        draft.matchesDisk = false;
      }
    }
    if (isCancelled()) return null;
    if (server === null && drafts) {
      // API unreachable: keep the server rows we already know about.
      for (const row of drafts) if (row.source === 'server' && !merged.some((m) => m.id === row.id)) merged.push(row);
    }
    return merged;
  };

  const reload = () => {
    void load(() => false).then((merged) => merged && setDrafts(merged));
  };
  const initialLoad = useEffectEvent((isCancelled: () => boolean) => load(isCancelled));
  const onPending = useEffectEvent(reload);

  useEffect(() => {
    if (!ready || checked) return;
    let cancelled = false;
    void initialLoad(() => cancelled).then((merged) => {
      if (!merged) return;
      setDrafts(merged);
      setChecked(true);
      if (merged.length > 0) setDialogOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ready, checked, projectId, ownGeneration]);

  // A path became recovery pending while editing ("Later" then typing): list that draft again.
  useEffect(() => {
    if (checked && pendingPaths.length > 0) onPending();
  }, [checked, pendingPaths]);

  const removeRow = (id: string) => setDrafts((list) => (list ? list.filter((d) => d.id !== id) : list));

  const draftText = async (draft: RecoverableDraft): Promise<string | null> => {
    if (draft.text !== undefined) return draft.text;
    const full = await fetchDraft(projectId, draft.path).catch(() => null);
    if (!full || full.generation !== draft.generation) return null;
    return full.text ?? null;
  };

  /** Restores the draft into the editor buffer (dirty). Never writes the file. */
  const restore = async (draft: RecoverableDraft): Promise<boolean> => {
    setBusy(draft.path);
    try {
      const text = await draftText(draft);
      if (text === null) return false;
      const { documents, session } = projectEditor;
      const outcome = await documents.open(draft.path);
      if (outcome !== 'opened' && outcome !== 'activated') {
        return false;
      }
      session.replaceContent({ path: draft.path, text, eol: draft.eol, bom: draft.bom }, { asBase: false });
      const version = session.getVersion(draft.path) ?? 0;
      // Our next draft for this path replaces exactly the restored server draft.
      if (draft.supersedes) persister.supersede(draft.path, draft.supersedes, version);
      // Identical to disk: nothing left to recover, resolve the server draft now.
      if (!session.isDirty(draft.path)) await persister.settled(draft.path, version);
      if (draft.source === 'local') await localDraftStore().remove(projectId, draft.path, draft.bufferVersion, draft.generation);
      removeRow(draft.id);
      setCompare(null);
      return true;
    } finally {
      setBusy(null);
    }
  };

  /** Deletes the draft (explicit, confirmed action); our drafts for the path resume. */
  const discard = async (draft: RecoverableDraft): Promise<void> => {
    setBusy(draft.path);
    try {
      if (draft.source === 'server' || draft.supersedes) {
        const target = draft.supersedes ?? { generation: draft.generation, version: draft.bufferVersion };
        try {
          await deleteDraft(projectId, { path: draft.path, generation: target.generation, bufferVersion: target.version });
        } catch {
          // Not deleted (offline, or it changed meanwhile): keep the row, never resume over it.
          reload();
          return;
        }
      }
      await localDraftStore().remove(projectId, draft.path, draft.bufferVersion, draft.generation);
      removeRow(draft.id);
      setCompare(null);
      const blocking = persister.recoveryPending(draft.path);
      if (blocking && blocking.generation === (draft.supersedes?.generation ?? draft.generation)) await persister.resume(draft.path);
    } finally {
      setBusy(null);
    }
  };

  const openCompare = async (draft: RecoverableDraft): Promise<void> => {
    setBusy(draft.path);
    try {
      const [text, disk] = await Promise.all([draftText(draft), fetchDocument(projectId, draft.path).catch(() => null)]);
      setCompare({ draft, disk, draftText: text ?? '' });
    } finally {
      setBusy(null);
    }
  };

  return {
    drafts: drafts ?? [],
    /** Open tabs whose drafts wait until another session's draft is resolved. */
    pendingPaths,
    dialogOpen: dialogOpen && (drafts?.length ?? 0) > 0,
    setDialogOpen,
    busy,
    compare,
    closeCompare: () => setCompare(null),
    restore,
    discard,
    openCompare,
  };
}

export type RecoveryController = ReturnType<typeof useRecovery>;
