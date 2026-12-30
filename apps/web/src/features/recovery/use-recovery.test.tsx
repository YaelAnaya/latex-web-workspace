import { ApiError } from '@latexws/api-client';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectEditor } from '@/features/editor/lib/project-editor';
import type { Draft, DraftWriteRequest } from '@/lib/api-contract';
import { DraftPersister } from './lib/draft-persister';
import { createMemoryDraftStore, type LocalDraft, type LocalDraftStore } from './lib/local-drafts';
import type * as LocalDraftsModule from './lib/local-drafts';
import { mergeDrafts, useRecovery } from './use-recovery';

/* ---------- fake backend (drafts) ---------- */

const DISK = 'd'.repeat(64);
interface StoredDraft {
  path: string;
  text: string;
  generation: string;
  bufferVersion: number;
  updatedAt: string;
}
let serverDrafts: StoredDraft[];
let deleteFails = false;
let puts: DraftWriteRequest[];
let store: LocalDraftStore;

const asDraft = (d: StoredDraft, withText = false): Draft =>
  ({ path: d.path, baseHash: DISK, diskHash: DISK, eol: 'LF', bom: false, generation: d.generation, bufferVersion: d.bufferVersion, updatedAt: d.updatedAt, sizeBytes: d.text.length, text: withText ? d.text : null }) as Draft;

vi.mock('./api', () => ({
  listDrafts: async () => serverDrafts.map((d) => asDraft(d)),
  fetchDraft: async (_p: string, path: string) => {
    const d = serverDrafts.find((x) => x.path === path);
    return d ? asDraft(d, true) : null;
  },
  deleteDraft: async (_p: string, ref: { path: string; generation: string; bufferVersion: number }) => {
    if (deleteFails) throw new ApiError({ status: 0, code: 'NETWORK_ERROR', detail: 'offline', requestId: null, retryable: true });
    serverDrafts = serverDrafts.filter((d) => !(d.path === ref.path && d.generation === ref.generation && d.bufferVersion <= ref.bufferVersion));
  },
}));
vi.mock('@/features/editor/api', () => ({
  fetchDocument: async (_p: string, path: string) => ({ path, text: 'disk', diskHash: DISK, eol: 'LF', bom: false }),
}));
vi.mock('./lib/local-drafts', async (importOriginal) => {
  const original = await importOriginal<typeof LocalDraftsModule>();
  return { ...original, localDraftStore: () => store };
});

/** Server PUT: a draft of another generation is only replaced by an exact supersede. */
async function putDraft(body: DraftWriteRequest): Promise<Draft> {
  puts.push(body);
  const existing = serverDrafts.find((d) => d.path === body.path);
  if (existing && existing.generation !== body.generation) {
    const s = body.supersede;
    if (!s || s.generation !== existing.generation || s.version !== existing.bufferVersion) {
      throw new ApiError({
        status: 409,
        code: 'DRAFT_RECOVERY_PENDING',
        detail: 'pending',
        requestId: null,
        retryable: false,
        extensions: { pendingDraft: { path: existing.path, generation: existing.generation, bufferVersion: existing.bufferVersion, updatedAt: existing.updatedAt, baseHash: DISK } },
      });
    }
  }
  const stored = { path: body.path, text: body.text, generation: body.generation, bufferVersion: body.bufferVersion, updatedAt: '2026-02-01T00:00:00Z' };
  serverDrafts = [...serverDrafts.filter((d) => d.path !== body.path), stored];
  return asDraft(stored);
}

/* ---------- fake editor projectEditor ---------- */

function fakeSpace() {
  const buffers = new Map<string, { text: string; version: number }>();
  let versions = 10; // like EditorSession: monotonic across the session
  const projectEditor = {
    documents: {
      open: vi.fn(async (path: string) => {
        if (!buffers.has(path)) buffers.set(path, { text: 'disk', version: 0 });
        return 'opened';
      }),
    },
    session: {
      replaceContent: vi.fn((doc: { path: string; text: string }) => {
        const b = buffers.get(doc.path)!;
        buffers.set(doc.path, { text: doc.text, version: Math.max(b.version, ++versions) });
        return true;
      }),
      getVersion: (path: string) => buffers.get(path)?.version ?? null,
      isDirty: (path: string) => (buffers.get(path)?.text ?? 'disk') !== 'disk',
    },
  };
  return { projectEditor: projectEditor as unknown as ProjectEditor, buffers };
}

const A: StoredDraft = { path: 'main.tex', text: 'A: unsaved work', generation: 'crashed', bufferVersion: 5, updatedAt: '2026-01-01T00:00:00Z' };
const snap = (bufferVersion: number, text: string) => ({ path: 'main.tex', text, baseHash: DISK, eol: 'LF' as const, bom: false, bufferVersion });

describe('mergeDrafts', () => {
  const local = (generation: string, text: string, updatedAt: string, bufferVersion = 1): LocalDraft => ({
    projectId: 'p1',
    path: 'main.tex',
    text,
    baseHash: DISK,
    eol: 'LF',
    bom: false,
    generation,
    bufferVersion,
    updatedAt,
  });

  it('keeps one row per generation: a later session never hides an earlier draft of the same file', () => {
    const rows = mergeDrafts([asDraft(A)], [local('later', 'B', '2026-01-02T00:00:00Z')], 'current');
    expect(rows.map((r) => [r.source, r.generation])).toEqual([
      ['server', 'crashed'],
      ['local', 'later'],
    ]);
    expect(rows[0]!.supersedes).toEqual({ generation: 'crashed', version: 5 });
    expect(rows[1]!.supersedes).toBeUndefined();
  });

  it('merges the same generation (newest wins) and restoring the local copy supersedes the server one', () => {
    const rows = mergeDrafts([asDraft(A)], [local('crashed', 'A+', '2026-01-03T00:00:00Z', 6)], null);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'local', text: 'A+', supersedes: { generation: 'crashed', version: 5 } });
  });

  it('excludes every generation of this editor instance', () => {
    expect(mergeDrafts([asDraft(A)], [local('mine', 'x', 'z')], new Set(['crashed', 'mine']))).toEqual([]);
  });
});

describe('useRecovery + DraftPersister (FR-12)', () => {
  let persister: DraftPersister;

  beforeEach(() => {
    serverDrafts = [{ ...A }];
    deleteFails = false;
    puts = [];
    store = createMemoryDraftStore();
    persister = new DraftPersister({
      projectId: 'p1',
      put: putDraft,
      remove: async (ref) => {
        serverDrafts = serverDrafts.filter((d) => !(d.path === ref.path && d.generation === ref.generation && d.bufferVersion <= ref.bufferVersion));
      },
      local: store,
      getGeneration: () => 'new-tab',
    });
  });

  afterEach(() => persister.dispose());

  async function setup() {
    const { projectEditor, buffers } = fakeSpace();
    const hook = renderHook(() => useRecovery({ projectId: 'p1', projectEditor, drafts: persister, ready: true, ownGeneration: 'new-tab' }));
    await waitFor(() => expect(hook.result.current.dialogOpen).toBe(true));
    return { hook, projectEditor, buffers };
  }

  /** "Later", then typing in the same file: our draft is refused and kept locally. */
  async function laterThenType(hook: Awaited<ReturnType<typeof setup>>['hook']) {
    act(() => hook.result.current.setDialogOpen(false));
    await act(async () => {
      await persister.write(snap(1, 'disk+x'));
    });
    await waitFor(() => expect(hook.result.current.pendingPaths).toEqual(['main.tex']));
  }

  it('"Later" keeps the draft; typing marks the tab pending and never replaces it', async () => {
    const { hook } = await setup();
    await laterThenType(hook);
    expect(hook.result.current.dialogOpen).toBe(false);
    expect(hook.result.current.drafts.map((d) => d.id)).toEqual(['server:crashed:main.tex']);
    expect(serverDrafts).toEqual([A]);
    expect((await store.get('p1', 'main.tex', 'new-tab'))?.text).toBe('disk+x');
  });

  it('Restore puts the original text in the buffer and the next draft supersedes it', async () => {
    const { hook, projectEditor, buffers } = await setup();
    await laterThenType(hook);
    await act(async () => {
      expect(await hook.result.current.restore(hook.result.current.drafts[0]!)).toBe(true);
    });
    expect(projectEditor.session.replaceContent).toHaveBeenCalledWith(expect.objectContaining({ path: 'main.tex', text: 'A: unsaved work' }), { asBase: false });
    expect(hook.result.current.pendingPaths).toEqual([]);
    expect(hook.result.current.drafts).toEqual([]);
    const version = buffers.get('main.tex')!.version;
    await act(async () => {
      await persister.write(snap(version, 'A: unsaved work'));
    });
    expect(puts.at(-1)).toMatchObject({ generation: 'new-tab', supersede: { generation: 'crashed', version: 5 } });
    expect(serverDrafts).toEqual([expect.objectContaining({ generation: 'new-tab', text: 'A: unsaved work' })]);
  });

  it('Discard deletes the other draft, then our kept edits reach the server', async () => {
    const { hook } = await setup();
    await laterThenType(hook);
    await act(async () => {
      await hook.result.current.discard(hook.result.current.drafts[0]!);
    });
    expect(hook.result.current.pendingPaths).toEqual([]);
    expect(hook.result.current.drafts).toEqual([]);
    expect(serverDrafts).toEqual([expect.objectContaining({ generation: 'new-tab', text: 'disk+x' })]);
    expect(puts.at(-1)?.supersede).toBeUndefined();
    expect(await store.list('p1')).toEqual([]);
  });

  it('a failed Discard keeps the draft listed and our edits pending', async () => {
    const { hook } = await setup();
    await laterThenType(hook);
    deleteFails = true;
    await act(async () => {
      await hook.result.current.discard(hook.result.current.drafts[0]!);
    });
    expect(hook.result.current.pendingPaths).toEqual(['main.tex']);
    await waitFor(() => expect(hook.result.current.drafts.map((d) => d.generation)).toEqual(['crashed']));
    expect(serverDrafts).toEqual([A]);
  });

  it('after a reload both the original draft and the later local edits are offered', async () => {
    const first = await setup();
    await laterThenType(first.hook);
    first.hook.unmount();
    // New page: a new generation and a new persister; IndexedDB still has "disk+x".
    const { projectEditor } = fakeSpace();
    const next = renderHook(() => useRecovery({ projectId: 'p1', projectEditor, drafts: new DraftPersister({ projectId: 'p1', put: putDraft, remove: async () => undefined, local: store, getGeneration: () => 'reloaded' }), ready: true, ownGeneration: 'reloaded' }));
    await waitFor(() => expect(next.result.current.drafts).toHaveLength(2));
    const original = next.result.current.drafts.find((d) => d.source === 'server')!;
    await act(async () => {
      await next.result.current.restore(original);
    });
    expect(projectEditor.session.replaceContent).toHaveBeenCalledWith(expect.objectContaining({ text: 'A: unsaved work' }), { asBase: false });
  });
});
