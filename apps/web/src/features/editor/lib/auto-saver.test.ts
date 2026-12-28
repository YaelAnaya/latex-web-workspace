import { ApiError } from '@latexws/api-client';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentSnapshot } from '@/lib/api-contract';
import type { SaveDocumentInput, SaveDocumentResult } from '../api';
import { AUTO_SAVE, AutoSaver } from './auto-saver';
import { DocumentController, type Notice } from './document-controller';
import { EditorSession } from './editor-session';

describe('AutoSaver', () => {
  let session: EditorSession;
  let view: EditorView;
  let documents: DocumentController;
  let saver: AutoSaver;
  let stop: () => void;
  let saves: string[];
  let notices: Notice[];
  let blocked: Set<string>;
  let respond: (input: SaveDocumentInput) => Promise<SaveDocumentResult>;

  const ok = async (input: SaveDocumentInput): Promise<SaveDocumentResult> => ({ path: input.path, diskHash: `h${saves.length}`, eol: 'LF', bom: false, created: false });
  const fail = (status: number, code: string, extensions = {}) => async () => {
    throw new ApiError({ status, code, detail: code, requestId: null, retryable: false, extensions });
  };
  const open = (path: string, eol: DocumentSnapshot['eol'] = 'LF') => session.open({ path, text: 'x', diskHash: 'h0', eol, bom: false }, true);
  const type = (text: string) => view.dispatch({ changes: { from: 0, insert: text } });
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    session = new EditorSession();
    view = new EditorView({ dispatchTransactions: (trs) => trs.forEach((tr) => session.applyTransaction(tr)) });
    session.attachView(view);
    saves = [];
    notices = [];
    blocked = new Set();
    respond = ok;
    documents = new DocumentController({
      session,
      fetchDocument: async () => Promise.reject(new Error('unused')),
      saveDocument: (input) => {
        saves.push(input.text);
        return respond(input);
      },
      getLeaseGeneration: () => 'g',
      notify: (n) => notices.push(n),
    });
    saver = new AutoSaver({ session, documents, isBlocked: (path) => blocked.has(path) });
    stop = saver.start();
    saver.setEnabled(true);
    open('a.tex');
  });
  afterEach(() => {
    stop();
    session.detachView();
    view.destroy();
    vi.useRealTimers();
  });

  it('saves once after typing pauses, without a notice', async () => {
    type('1');
    await wait(AUTO_SAVE.DELAY_MS - 100);
    type('2');
    await wait(AUTO_SAVE.DELAY_MS - 100);
    expect(saves).toEqual([]);
    await wait(100);
    expect(saves).toEqual(['21x']);
    expect(session.isDirty('a.tex')).toBe(false);
    expect(notices).toEqual([]);
  });

  it('does nothing while off; turning it on saves what was pending', async () => {
    saver.setEnabled(false);
    type('1');
    await wait(60_000);
    expect(saves).toEqual([]);
    saver.setEnabled(true);
    await wait(AUTO_SAVE.DELAY_MS);
    expect(saves).toEqual(['1x']);
  });

  it('flush saves now', async () => {
    type('1');
    saver.flush();
    await wait(0);
    expect(saves).toEqual(['1x']);
  });

  it('edits made during a save are saved afterwards', async () => {
    let release = () => {};
    respond = (input) => new Promise((resolve) => (release = () => void ok(input).then(resolve)));
    type('1');
    await wait(AUTO_SAVE.DELAY_MS);
    type('2');
    await wait(AUTO_SAVE.DELAY_MS);
    expect(saves).toEqual(['1x']); // never two requests for one file
    respond = ok;
    release();
    await wait(0);
    expect(saves).toEqual(['1x', '21x']);
    expect(session.isDirty('a.tex')).toBe(false);
  });

  it('stops at a conflict and never overwrites the file on disk', async () => {
    respond = fail(412, 'PRECONDITION_FAILED', { currentHash: 'other' });
    type('1');
    await wait(AUTO_SAVE.DELAY_MS);
    expect(documents.getConflict('a.tex')).not.toBeNull();
    type('2');
    await wait(120_000);
    expect(saves).toHaveLength(1);
  });

  it('retries a failed save with a growing delay and announces it once', async () => {
    respond = fail(500, 'INTERNAL');
    type('1');
    await wait(AUTO_SAVE.DELAY_MS);
    type('2'); // does not bring the retry forward
    await wait(AUTO_SAVE.RETRY_MS - 1);
    expect(saves).toHaveLength(1);
    await wait(1);
    expect(saves).toHaveLength(2);
    await wait(AUTO_SAVE.RETRY_MS);
    expect(saves).toHaveLength(2);
    respond = ok;
    await wait(AUTO_SAVE.RETRY_MS);
    expect(saves).toHaveLength(3);
    expect(session.isDirty('a.tex')).toBe(false);
    expect(notices).toHaveLength(1);
  });

  it('leaves mixed line endings and pending recovery drafts to the user', async () => {
    open('mixed.tex', 'MIXED');
    type('1');
    await wait(AUTO_SAVE.DELAY_MS);
    expect(saves).toEqual([]);
    open('b.tex');
    blocked.add('b.tex');
    type('1');
    await wait(AUTO_SAVE.DELAY_MS);
    expect(saves).toEqual([]);
    blocked.clear();
    saver.resume();
    await wait(AUTO_SAVE.DELAY_MS);
    expect(saves).toEqual(['1x']);
  });
});
