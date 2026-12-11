import { useEffect, useState } from 'react';
import type { EditorWorkspace } from '@/features/editor/lib/editor-workspace';
import type { Draft, DocumentSnapshot, Eol } from '@/lib/api-contract';
import { deleteDraft, fetchDraft, listDrafts } from './api';
import { fetchDocument } from '@/features/editor/api';
import { localDraftStore, type LocalDraft } from './lib/local-drafts';

/**
 * Recovery of unsaved buffers from a previous session (APP_FLOW §2.5/§8, TRD §3).
 *
 * Lists server drafts (other generations than ours) and IndexedDB drafts left
 * by earlier sessions. For each: Restore (into the buffer, dirty — never to
 * disk), Compare (disk vs draft), Discard (explicit). Cancelling keeps the
 * draft; the banner stays until every draft is resolved.
 */

export interface RecoverableDraft {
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
}

export function mergeDrafts(server: readonly Draft[], local: readonly LocalDraft[], ownGeneration: string | null): RecoverableDraft[] {
  const byPath = new Map<string, RecoverableDraft>();
  for (const d of server) {
    if (ownGeneration && d.generation === ownGeneration) continue;
    byPath.set(d.path, {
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
    });
  }
  for (const d of local) {
    if (ownGeneration && d.generation === ownGeneration) continue;
    const existing = byPath.get(d.path);
    if (existing && existing.updatedAt >= d.updatedAt) continue;
    byPath.set(d.path, {
      path: d.path,
      source: 'local',
      updatedAt: d.updatedAt,
      baseHash: d.baseHash,
      diskHash: existing?.diskHash ?? null,
      matchesDisk: existing ? existing.diskHash !== null && existing.diskHash === d.baseHash : null,
      generation: d.generation,
      bufferVersion: d.bufferVersion,
      eol: d.eol,
      bom: d.bom,
      sizeBytes: new TextEncoder().encode(d.text).length,
      text: d.text,
    });
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export interface CompareTarget {
  draft: RecoverableDraft;
  disk: DocumentSnapshot | null;
  draftText: string;
}

export function useRecovery(options: {
  projectId: string;
  workspace: EditorWorkspace;
  /** Only look once the session is restored and the lease outcome is known. */
  ready: boolean;
  ownGeneration: string | null;
}) {
  const { projectId, workspace, ready, ownGeneration } = options;
  const [drafts, setDrafts] = useState<RecoverableDraft[] | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [compare, setCompare] = useState<CompareTarget | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!ready || checked) return;
    let cancelled = false;
    (async () => {
      const [server, local] = await Promise.all([listDrafts(projectId).catch(() => [] as Draft[]), localDraftStore().list(projectId)]);
      if (cancelled) return;
      const merged = mergeDrafts(server, local, ownGeneration);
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
      if (cancelled) return;
      setDrafts(merged);
      setChecked(true);
      if (merged.length > 0) setDialogOpen(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, checked, projectId, ownGeneration]);

  const remove = (path: string) => setDrafts((list) => (list ? list.filter((d) => d.path !== path) : list));

  const draftText = async (draft: RecoverableDraft): Promise<string | null> => {
    if (draft.text !== undefined) return draft.text;
    const full = await fetchDraft(projectId, draft.path).catch(() => null);
    return full?.text ?? null;
  };

  /** Restores the draft into the editor buffer (dirty). Never writes the file. */
  const restore = async (draft: RecoverableDraft): Promise<boolean> => {
    setBusy(draft.path);
    try {
      const text = await draftText(draft);
      if (text === null) return false;
      const { documents, session } = workspace;
      const outcome = await documents.open(draft.path);
      if (outcome !== 'opened' && outcome !== 'activated') {
        return false;
      }
      session.replaceContent({ path: draft.path, text, eol: draft.eol, bom: draft.bom }, { asBase: false });
      if (draft.source === 'local') await localDraftStore().remove(projectId, draft.path, draft.bufferVersion);
      remove(draft.path);
      setCompare(null);
      return true;
    } finally {
      setBusy(null);
    }
  };

  /** Deletes the draft (explicit action). */
  const discard = async (draft: RecoverableDraft): Promise<void> => {
    setBusy(draft.path);
    try {
      if (draft.source === 'server') {
        await deleteDraft(projectId, { path: draft.path, generation: draft.generation, bufferVersion: draft.bufferVersion }).catch(() => undefined);
      }
      await localDraftStore().remove(projectId, draft.path, draft.bufferVersion);
      remove(draft.path);
      setCompare(null);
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
