import { ApiError } from '@latexws/api-client';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentSnapshot } from '@/lib/api-contract';
import type { SaveDocumentInput, SaveDocumentResult } from '../api';
import {
  CONFLICT_KINDS,
  decideExternalChange,
  DocumentController,
  EXTERNAL_DECISIONS,
  NOTICES,
  SAVE_OUTCOMES,
  type Notice,
} from './document-controller';
import { EditorSession } from './editor-session';

const problem = (status: number, code: string, extensions: Record<string, unknown> = {}) =>
  new ApiError({ status, code, detail: code, requestId: null, retryable: false, extensions });

describe('decideExternalChange', () => {
  const base = { open: true, dirty: false, baseHash: 'h1', saving: false };
  it.each([
    [{ ...base, open: false }, 'h2', EXTERNAL_DECISIONS.IGNORE],
    [base, 'h1', EXTERNAL_DECISIONS.IGNORE], // our own save / no-op
    [base, 'h2', EXTERNAL_DECISIONS.RELOAD],
    [{ ...base, dirty: true }, 'h2', EXTERNAL_DECISIONS.CONFLICT],
    [{ ...base, saving: true }, 'h2', EXTERNAL_DECISIONS.DEFER],
    [{ ...base, dirty: true }, null, EXTERNAL_DECISIONS.CONFLICT], // deleted under a dirty buffer
    [base, null, EXTERNAL_DECISIONS.RELOAD], // deleted, clean: close
  ])('%o + %s → %s', (facts, hash, expected) => {
    expect(decideExternalChange(facts, hash)).toBe(expected);
  });
});

describe('DocumentController', () => {
  let session: EditorSession;
  let view: EditorView;
  let host: HTMLElement;
  let disk: Map<string, DocumentSnapshot>;
  let notices: Notice[];
  let saveImpl: (input: SaveDocumentInput) => Promise<SaveDocumentResult>;
  let controller: DocumentController;
  const saves: SaveDocumentInput[] = [];

  const write = (path: string, text: string, hash: string) => disk.set(path, { path, text, diskHash: hash, eol: 'LF', bom: false });

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    session = new EditorSession();
    view = new EditorView({ parent: host, dispatchTransactions: (trs) => trs.forEach((tr) => session.applyTransaction(tr)) });
    session.attachView(view);
    disk = new Map();
    notices = [];
    saves.length = 0;
    saveImpl = async (input) => {
      saves.push(input);
      const current = disk.get(input.path);
      if (!input.create && current && current.diskHash !== input.baseHash) throw problem(412, 'PRECONDITION_FAILED', { currentHash: current.diskHash });
      const hash = `saved-${saves.length}`;
      write(input.path, input.text, hash);
      return { path: input.path, diskHash: hash, eol: 'LF', bom: false, created: !!input.create };
    };
    controller = new DocumentController({
      session,
      fetchDocument: async (path) => {
        const doc = disk.get(path);
        if (!doc) throw problem(404, 'DOCUMENT_NOT_FOUND');
        return { ...doc };
      },
      saveDocument: (input) => saveImpl(input),
      getLeaseGeneration: () => 'lease-1',
      notify: (n) => notices.push(n),
    });
  });

  afterEach(() => {
    session.detachView();
    view.destroy();
    host.remove();
  });

  const type = (text: string, at = view.state.doc.length) => view.dispatch({ changes: { from: at, insert: text } });

  it('opens once even when asked twice concurrently, and reports unsupported encodings', async () => {
    write('a.tex', 'hello', 'h1');
    const fetch = vi.fn(async (path: string) => ({ ...disk.get(path)! }));
    const c = new DocumentController({ session, fetchDocument: fetch, saveDocument: saveImpl, getLeaseGeneration: () => null, notify: (n) => notices.push(n) });
    await Promise.all([c.open('a.tex'), c.open('a.tex')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(session.getActivePath()).toBe('a.tex');

    const bad = new DocumentController({
      session,
      fetchDocument: async () => {
        throw problem(422, 'UNSUPPORTED_ENCODING');
      },
      saveDocument: saveImpl,
      getLeaseGeneration: () => null,
      notify: (n) => notices.push(n),
    });
    expect(await bad.open('img.bin')).toBe('unsupported');
    expect(session.has('img.bin')).toBe(false);
    expect(notices.at(-1)).toMatchObject({ kind: NOTICES.UNSUPPORTED_ENCODING });
  });

  it('saves with If-Match base hash, lease generation and buffer version', async () => {
    write('a.tex', 'v1', 'h1');
    await controller.open('a.tex');
    type('!');
    const version = session.getVersion('a.tex');
    expect(await controller.save('a.tex')).toBe(SAVE_OUTCOMES.SAVED);
    expect(saves[0]).toMatchObject({ path: 'a.tex', text: 'v1!', baseHash: 'h1', generation: 'lease-1', version, create: false });
    expect(session.isDirty('a.tex')).toBe(false);
    expect(session.getBaseHash('a.tex')).toBe('saved-1');
    expect(await controller.save('a.tex')).toBe(SAVE_OUTCOMES.CLEAN);
  });

  it('reloads a clean tab silently on an external change, keeping the cursor', async () => {
    write('a.tex', 'line one\nline two\n', 'h1');
    await controller.open('a.tex');
    view.dispatch({ selection: EditorSelection.cursor(12) }); // inside "line two"
    write('a.tex', 'PREFIX\nline one\nline two\n', 'h2');
    expect(await controller.handleExternalChange({ path: 'a.tex', diskHash: 'h2', origin: 'cli' })).toBe(EXTERNAL_DECISIONS.RELOAD);
    expect(view.state.doc.toString()).toBe('PREFIX\nline one\nline two\n');
    expect(view.state.selection.main.head).toBe(12 + 7); // mapped through the insertion
    expect(session.isDirty('a.tex')).toBe(false);
    expect(session.getBaseHash('a.tex')).toBe('h2');
  });

  it('raises a conflict for a dirty tab; Reload discards mine, Keep mine rebases on disk', async () => {
    write('a.tex', 'base', 'h1');
    await controller.open('a.tex');
    type(' mine');
    write('a.tex', 'theirs', 'h2');
    await controller.handleExternalChange({ path: 'a.tex', diskHash: 'h2', origin: 'mcp' });
    expect(controller.getSnapshot().conflicts).toEqual([{ path: 'a.tex', kind: CONFLICT_KINDS.MODIFIED, diskHash: 'h2', origin: 'mcp', source: 'event' }]);
    expect(view.state.doc.toString()).toBe('base mine'); // never touched
    // While unresolved, saving is refused (no blind overwrite).
    expect(await controller.save('a.tex')).toBe(SAVE_OUTCOMES.CONFLICT);
    expect(saves).toHaveLength(0);

    expect(await controller.resolveKeepMine('a.tex')).toBe(true);
    expect(controller.getSnapshot().conflicts).toEqual([]);
    expect(session.isDirty('a.tex')).toBe(true);
    expect(await controller.save('a.tex')).toBe(SAVE_OUTCOMES.SAVED);
    expect(saves[0]).toMatchObject({ baseHash: 'h2', text: 'base mine' });

    // Second round: Reload takes the disk version.
    type('!!');
    write('a.tex', 'external again', 'h3');
    await controller.handleExternalChange({ path: 'a.tex', diskHash: 'h3' });
    expect(await controller.resolveReload('a.tex')).toBe(true);
    expect(view.state.doc.toString()).toBe('external again');
    expect(session.isDirty('a.tex')).toBe(false);
  });

  it('turns a 412 on save into a conflict with the current hash', async () => {
    write('a.tex', 'v1', 'h1');
    await controller.open('a.tex');
    type('x');
    write('a.tex', 'changed on disk', 'h9'); // no event received (e.g. offline)
    expect(await controller.save('a.tex')).toBe(SAVE_OUTCOMES.CONFLICT);
    expect(controller.getConflict('a.tex')).toMatchObject({ kind: CONFLICT_KINDS.MODIFIED, diskHash: 'h9', source: 'save' });
  });

  it('defers external events while a save is in flight and ignores the echo of its own save', async () => {
    write('a.tex', 'v1', 'h1');
    await controller.open('a.tex');
    type('2');
    let release!: () => void;
    const original = saveImpl;
    saveImpl = (input) => new Promise((resolve) => (release = () => void original(input).then(resolve)));
    const saving = controller.save('a.tex');
    // Echo of our own save arrives before the PUT response.
    expect(await controller.handleExternalChange({ path: 'a.tex', diskHash: 'saved-1', origin: 'ui' })).toBe(EXTERNAL_DECISIONS.DEFER);
    release();
    expect(await saving).toBe(SAVE_OUTCOMES.SAVED);
    await Promise.resolve();
    expect(controller.getSnapshot().conflicts).toEqual([]);
    expect(notices.some((n) => n.kind === NOTICES.RELOADED)).toBe(false);
  });

  it('handles deletes: clean tabs close, dirty tabs conflict and Keep mine re-creates on save', async () => {
    write('a.tex', 'a', 'ha');
    write('dir/b.tex', 'b', 'hb');
    await controller.open('a.tex');
    await controller.open('dir/b.tex');
    type('!'); // b dirty
    disk.delete('a.tex');
    disk.delete('dir/b.tex');
    controller.handleDeleted('a.tex');
    controller.handleDeleted('dir');
    await Promise.resolve();
    expect(session.has('a.tex')).toBe(false);
    expect(controller.getConflict('dir/b.tex')).toMatchObject({ kind: CONFLICT_KINDS.DELETED });
    expect(await controller.resolveKeepMine('dir/b.tex')).toBe(true);
    expect(await controller.save('dir/b.tex')).toBe(SAVE_OUTCOMES.SAVED);
    expect(saves.at(-1)).toMatchObject({ path: 'dir/b.tex', create: true, text: 'b!' });
  });

  it('follows renames (tab, conflict) and reports lease errors', async () => {
    write('old/a.tex', 'a', 'h1');
    await controller.open('old/a.tex');
    controller.handleRenamed('old', 'new');
    expect(session.paths()).toEqual(['new/a.tex']);
    expect(session.getActivePath()).toBe('new/a.tex');

    const onLeaseError = vi.fn();
    const c = new DocumentController({
      session,
      fetchDocument: async () => disk.get('old/a.tex')!,
      saveDocument: async () => {
        throw problem(409, 'LEASE_CONFLICT');
      },
      getLeaseGeneration: () => 'g',
      notify: (n) => notices.push(n),
      onLeaseError,
    });
    type('x');
    expect(await c.save('new/a.tex')).toBe(SAVE_OUTCOMES.FAILED);
    expect(onLeaseError).toHaveBeenCalled();
    expect(notices.at(-1)).toMatchObject({ kind: NOTICES.LEASE });
    expect(session.isDirty('new/a.tex')).toBe(true);
  });

  it('refuses to save while read-only and asks for confirmation on MIXED EOL', async () => {
    disk.set('m.tex', { path: 'm.tex', text: 'a\nb\n', diskHash: 'hm', eol: 'MIXED', bom: false });
    await controller.open('m.tex');
    type('c');
    expect(await controller.save('m.tex')).toBe(SAVE_OUTCOMES.NEEDS_CONFIRMATION);
    expect(await controller.save('m.tex', { confirmedMixedEol: true })).toBe(SAVE_OUTCOMES.SAVED);
    expect(saves.at(-1)?.eol).toBe('LF');
    session.setReadOnly(true);
    type('d');
    expect(await controller.save('m.tex')).toBe(SAVE_OUTCOMES.READ_ONLY);
  });
});
