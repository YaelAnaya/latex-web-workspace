import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { socketFactory } from '@/test/fake-socket';
import { LSP_CLIENT_ERRORS, LSP_CONNECTION, LspClient, LspRequestError } from './lsp-client';
import type { LspDiagnosticsMessage } from './lsp-protocol';

type Sent = { requestId: string; method: string; path?: string; version?: { generation: string; version: number }; params?: Record<string, unknown> };

describe('LspClient', () => {
  let sockets: ReturnType<typeof socketFactory>;
  let client: LspClient;
  let diagnostics: LspDiagnosticsMessage[];
  let text: string;
  let version: { generation: string; version: number };

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = socketFactory();
    diagnostics = [];
    text = '\\section{A}';
    version = { generation: 'g1', version: 1 };
    client = new LspClient({
      projectId: 'p',
      url: 'ws://test/lsp',
      socketFactory: sockets.factory,
      baseDelayMs: 100,
      random: () => 1,
      changeDebounceMs: 50,
      onDiagnostics: (m) => diagnostics.push(m),
    });
  });

  afterEach(() => {
    client.stop();
    vi.useRealTimers();
  });

  const sent = () => sockets.latest().sent as Sent[];
  const connect = () => {
    client.start();
    sockets.latest().open();
    sockets.latest().receive({ type: 'status', state: 'ready', methods: ['complete'] });
  };

  it('opens documents on connect and correlates responses by requestId', async () => {
    client.openDocument('main.tex', version, () => text);
    connect();
    expect(sent()[0]).toMatchObject({ method: 'open', path: 'main.tex', version, params: { text } });
    expect(client.getSnapshot()).toMatchObject({ connection: LSP_CONNECTION.OPEN, server: 'ready' });

    const hover = client.request('hover', 'main.tex', { position: { line: 0, character: 2 } });
    const complete = client.request('complete', 'main.tex', { position: { line: 0, character: 3 } });
    const [hoverReq, completeReq] = sent().slice(-2);
    expect(hoverReq).toMatchObject({ method: 'hover', version });
    // Answer out of order: correlation is by requestId.
    sockets.latest().receive({ type: 'response', requestId: completeReq!.requestId, method: 'complete', version, stale: false, result: { isIncomplete: false, items: [] } });
    sockets.latest().receive({ type: 'response', requestId: hoverReq!.requestId, method: 'hover', version, stale: false, result: { contents: 'x', kind: 'plaintext' } });
    await expect(complete).resolves.toMatchObject({ stale: false, result: { items: [] } });
    await expect(hover).resolves.toMatchObject({ stale: false, result: { contents: 'x' } });
  });

  it('flushes a pending change before a request and reports stale results', async () => {
    client.openDocument('main.tex', version, () => text);
    connect();
    text = '\\section{AB}';
    version = { generation: 'g1', version: 2 };
    client.changeDocument('main.tex', version);
    const request = client.request('definition', 'main.tex', { position: { line: 0, character: 1 } });
    const methods = sent().map((m) => m.method);
    expect(methods.slice(-2)).toEqual(['change', 'definition']);
    expect(sent().at(-2)).toMatchObject({ version: { version: 2 }, params: { text: '\\section{AB}' } });
    const req = sent().at(-1)!;

    // The user typed again before the answer: the result is stale and dropped.
    client.changeDocument('main.tex', { generation: 'g1', version: 3 });
    sockets.latest().receive({ type: 'response', requestId: req.requestId, method: 'definition', version: { generation: 'g1', version: 2 }, stale: false, result: [] });
    await expect(request).resolves.toEqual({ stale: true, version: { generation: 'g1', version: 2 }, result: null });

    // Server-side stale flag is honoured too.
    const again = client.request('hover', 'main.tex', { position: { line: 0, character: 0 } });
    const hoverReq = sent().at(-1)!;
    sockets.latest().receive({ type: 'response', requestId: hoverReq.requestId, method: 'hover', version: { generation: 'g1', version: 3 }, stale: true });
    await expect(again).resolves.toMatchObject({ stale: true, result: null });
  });

  it('coalesces changes with a debounce', () => {
    client.openDocument('a.tex', version, () => text);
    connect();
    for (let v = 2; v <= 5; v++) client.changeDocument('a.tex', { generation: 'g1', version: v });
    vi.advanceTimersByTime(49);
    expect(sent().filter((m) => m.method === 'change')).toHaveLength(0);
    vi.advanceTimersByTime(1);
    const changes = sent().filter((m) => m.method === 'change');
    expect(changes).toHaveLength(1);
    expect(changes[0]!.version).toEqual({ generation: 'g1', version: 5 });
  });

  it('keeps at most 16 requests in flight and queues the rest', async () => {
    client.openDocument('a.tex', version, () => text);
    connect();
    const promises = Array.from({ length: 20 }, (_, i) => client.request('hover', 'a.tex', { position: { line: 0, character: i } }));
    for (const p of promises) p.catch(() => undefined); // the rest fail on stop()
    const requests = () => sent().filter((m) => m.method === 'hover');
    expect(requests()).toHaveLength(16);
    expect(client.inFlightCount()).toBe(16);
    sockets.latest().receive({ type: 'response', requestId: requests()[0]!.requestId, version, result: null });
    await promises[0];
    expect(requests()).toHaveLength(17);
    expect(client.inFlightCount()).toBe(16);
  });

  it('cancels aborted requests (queued: dropped, in flight: cancel message)', async () => {
    client.openDocument('a.tex', version, () => text);
    connect();
    const controller = new AbortController();
    const pending = client.request('complete', 'a.tex', { position: { line: 0, character: 1 } }, controller.signal);
    const req = sent().at(-1)!;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: LSP_CLIENT_ERRORS.ABORTED });
    expect(sent().at(-1)).toMatchObject({ method: 'cancel', params: { requestId: req.requestId } });
    // A late response for the cancelled request is ignored.
    sockets.latest().receive({ type: 'response', requestId: req.requestId, version, result: { isIncomplete: false, items: [] } });
    expect(client.inFlightCount()).toBe(0);
  });

  it('propagates server errors with their code', async () => {
    client.openDocument('a.tex', version, () => text);
    connect();
    const pending = client.request('symbols', 'a.tex', {});
    sockets.latest().receive({ type: 'response', requestId: sent().at(-1)!.requestId, error: { code: 'TOO_MANY_REQUESTS', message: 'slow down', retryable: true } });
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LspRequestError);
    expect(error).toMatchObject({ code: 'TOO_MANY_REQUESTS', retryable: true });
  });

  it('fails in-flight requests on disconnect, reconnects and re-opens every document', async () => {
    client.openDocument('a.tex', version, () => text);
    client.openDocument('b.bib', { generation: 'g2', version: 7 }, () => '@book{x,}');
    connect();
    const pending = client.request('hover', 'a.tex', { position: { line: 0, character: 0 } });
    sockets.latest().serverClose(1013);
    await expect(pending).rejects.toMatchObject({ code: LSP_CLIENT_ERRORS.UNAVAILABLE });
    expect(client.getSnapshot().connection).toBe(LSP_CONNECTION.RECONNECTING);
    // While disconnected, requests fail fast (completion just shows nothing).
    await expect(client.request('hover', 'a.tex', { position: { line: 0, character: 0 } })).rejects.toMatchObject({ code: LSP_CLIENT_ERRORS.UNAVAILABLE });

    text = 'edited while offline';
    client.changeDocument('a.tex', { generation: 'g1', version: 9 });
    vi.advanceTimersByTime(100);
    sockets.latest().open();
    const opens = sent().filter((m) => m.method === 'open');
    expect(opens.map((m) => [m.path, m.version?.version])).toEqual([
      ['a.tex', 9],
      ['b.bib', 7],
    ]);
    expect(opens[0]!.params).toEqual({ text: 'edited while offline' });
    // No stale change is replayed after the open.
    vi.advanceTimersByTime(100);
    expect(sent().filter((m) => m.method === 'change')).toHaveLength(0);
  });

  it('dispatches pushed diagnostics and stops on terminal close codes', () => {
    connect();
    sockets.latest().receive({ type: 'diagnostics', path: 'a.tex', version, diagnostics: [] });
    expect(diagnostics).toHaveLength(1);
    sockets.latest().receive({ type: 'error', code: 'PROJECT_NOT_TRUSTED', detail: 'trust it' });
    sockets.latest().serverClose(4403);
    vi.advanceTimersByTime(60_000);
    expect(client.getSnapshot()).toMatchObject({ connection: LSP_CONNECTION.CLOSED, closeCode: 4403, errorCode: 'PROJECT_NOT_TRUSTED' });
    expect(sockets.sockets).toHaveLength(1);
  });

  it('sends close for closed documents and never re-opens them', () => {
    client.openDocument('a.tex', version, () => text);
    connect();
    client.closeDocument('a.tex');
    expect(sent().at(-1)).toMatchObject({ method: 'close', path: 'a.tex' });
    sockets.latest().serverClose(1006);
    vi.advanceTimersByTime(100);
    sockets.latest().open();
    expect(sent().filter((m) => m.method === 'open')).toHaveLength(0);
  });
});
