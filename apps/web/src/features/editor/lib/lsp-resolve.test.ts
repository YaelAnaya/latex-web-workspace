import { CompletionContext, type Completion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocVersion } from '@/lib/api-contract';
import { socketFactory } from '@/test/fake-socket';
import { lspCompletionSource, nullLspAdapter, type LspAdapter, type LspCompletionItem, type LspResolvedItem } from './lsp-adapter';
import { LspClient } from './lsp-client';
import { createWsLspAdapter, fromWireCompletion } from './lsp-ws-adapter';

const v1: DocVersion = { generation: 'g', version: 1 };

type ResolveFn = (doc: unknown, item: { label: string; data: string }, signal: AbortSignal) => Promise<LspResolvedItem | null>;

/** A fake LSP adapter: `complete` returns the given items, `resolve` is the spy. */
function fakeAdapter(items: LspCompletionItem[], resolve: ResolveFn | null, supports = true): LspAdapter {
  return {
    ...nullLspAdapter,
    complete: async () => ({ items, isIncomplete: false, version: v1 }),
    ...(resolve ? { resolve, supportsResolve: () => supports } : {}),
  };
}

async function options(adapter: LspAdapter, resolveDelayMs = 0): Promise<Completion[]> {
  const source = lspCompletionSource({ adapter: () => adapter, documentRef: () => ({ path: 'a.tex', version: v1 }), resolveDelayMs });
  const result = await source(new CompletionContext(EditorState.create({ doc: '\\sec' }), 4, true));
  return [...(result?.options ?? [])];
}

type InfoFn = (completion: Completion) => Promise<Node | null> | Node | null;
const info = (completion: Completion) => (completion.info as InfoFn)(completion);

describe('completion documentation via resolve', () => {
  it('sends only the item label and opaque data, lazily, once per item (cached)', async () => {
    const resolve = vi.fn<ResolveFn>(async () => ({ documentation: 'Starts a **new** section.' }));
    const [section] = await options(fakeAdapter([{ label: '\\section', data: 'h-1' }], resolve));
    expect(resolve).not.toHaveBeenCalled(); // nothing until the row is selected
    const node = (await info(section!)) as HTMLElement;
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0]![1]).toEqual({ label: '\\section', data: 'h-1' });
    expect(node.querySelector('strong')?.textContent).toBe('new');
    expect(node.textContent).toContain('Starts a new section.');
    await info(section!);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('renders resolved text with the safe renderer: HTML in the payload stays literal text', async () => {
    const resolve: ResolveFn = async () => ({ documentation: '<img src=x onerror="alert(1)"><script>x()</script> [l](javascript:x)', detail: '<b>d</b>' });
    const [opt] = await options(fakeAdapter([{ label: 'x', data: 'h' }], resolve));
    const node = (await info(opt!)) as HTMLElement;
    expect(node.querySelector('img, script, a, iframe, b')).toBeNull();
    expect(node.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(node.textContent).toContain('<b>d</b>');
    for (const el of node.querySelectorAll('*')) expect([...el.attributes].map((a) => a.name).filter((n) => n !== 'class')).toEqual([]);
  });

  it('never calls resolve when the server did not advertise it, or items carry no data: static docs stay', async () => {
    const resolve = vi.fn<ResolveFn>(async () => ({ documentation: 'never' }));
    const items = [{ label: '\\a', data: 'h', documentation: 'static a' }, { label: '\\b', documentation: 'static b' }];
    const unsupported = await options(fakeAdapter(items, resolve, false));
    expect(unsupported.map((o) => o.info)).toEqual(['static a', 'static b']);
    const supported = await options(fakeAdapter(items, resolve, true));
    expect(typeof supported[0]!.info).toBe('function'); // has data
    expect(supported[1]!.info).toBe('static b'); // no data: no lazy load
    const noAdapterSupport = await options({ ...nullLspAdapter, complete: async () => ({ items, isIncomplete: false, version: v1 }) });
    expect(noAdapterSupport.map((o) => o.info)).toEqual(['static a', 'static b']);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('falls back to the documentation from `complete` (or nothing) when resolve yields nothing or fails', async () => {
    const [withDoc, withoutDoc] = await options(fakeAdapter([{ label: '\\a', data: 'h1', documentation: 'static a' }, { label: '\\b', data: 'h2' }], async () => null));
    expect((await info(withDoc!) as HTMLElement).textContent).toBe('static a');
    expect(await info(withoutDoc!)).toBeNull();
    const [thrown] = await options(fakeAdapter([{ label: '\\c', data: 'h3', documentation: 'static c' }], async () => Promise.reject(new Error('boom'))));
    expect((await info(thrown!) as HTMLElement).textContent).toBe('static c');
  });

  it('cancels the pending resolve when the selection moves; the late answer never reaches the pane', async () => {
    const signals: AbortSignal[] = [];
    const releases: ((value: LspResolvedItem | null) => void)[] = [];
    const resolve: ResolveFn = (_doc, _item, signal) => {
      signals.push(signal);
      return new Promise((r) => releases.push(r));
    };
    const [a, b] = await options(fakeAdapter([{ label: '\\a', data: 'h1' }, { label: '\\b', data: 'h2' }], resolve));
    const first = info(a!);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const second = info(b!); // selection moved
    expect(signals[0]!.aborted).toBe(true);
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    releases[0]!({ documentation: 'for a (late)' });
    releases[1]!({ documentation: 'for b' });
    expect(await first).toBeNull();
    expect(((await second) as HTMLElement).textContent).toBe('for b');
  });

  it('debounces: rows passed over quickly never send a request', async () => {
    const resolve = vi.fn<ResolveFn>(async () => ({ documentation: 'doc' }));
    const [a, b, c] = await options(fakeAdapter([{ label: '\\a', data: 'h1' }, { label: '\\b', data: 'h2' }, { label: '\\c', data: 'h3' }], resolve), 30);
    const p1 = info(a!);
    const p2 = info(b!);
    const p3 = info(c!);
    expect(await p1).toBeNull();
    expect(await p2).toBeNull();
    expect(((await p3) as HTMLElement).textContent).toBe('doc');
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0]![1]).toEqual({ label: '\\c', data: 'h3' });
  });
});

describe('resolve over the WebSocket client (fake LSP server)', () => {
  let sockets: ReturnType<typeof socketFactory>;
  let client: LspClient;
  type Sent = { requestId: string; method: string; path?: string; params?: Record<string, unknown> };
  const sent = () => sockets.latest().sent as Sent[];

  beforeEach(() => {
    sockets = socketFactory();
    client = new LspClient({ projectId: 'p', url: 'ws://test/lsp', socketFactory: sockets.factory, changeDebounceMs: 5 });
    client.openDocument('main.tex', v1, () => '\\sec');
  });
  afterEach(() => client.stop());

  const connect = (methods: string[]) => {
    client.start();
    sockets.latest().open();
    sockets.latest().receive({ type: 'status', state: 'ready', methods });
  };

  it('keeps the opaque data of complete items', () => {
    expect(fromWireCompletion({ label: '\\section', kind: 3, data: 'h-9' })).toMatchObject({ label: '\\section', data: 'h-9' });
    expect(fromWireCompletion({ label: '\\section', data: null })).not.toHaveProperty('data');
  });

  it('supportsResolve follows the status `methods` list', () => {
    const adapter = createWsLspAdapter(client);
    connect(['complete', 'hover']);
    expect(adapter.supportsResolve?.()).toBe(false);
    sockets.latest().receive({ type: 'status', state: 'ready', methods: ['complete', 'resolve'] });
    expect(adapter.supportsResolve?.()).toBe(true);
  });

  it('sends {method:"resolve", params:{item:{label,data}}} and maps documentation/detail', async () => {
    connect(['complete', 'resolve']);
    const adapter = createWsLspAdapter(client);
    const promise = adapter.resolve!({ path: 'main.tex', version: v1 }, { label: '\\section', data: 'h-1' }, new AbortController().signal);
    const request = sent().find((m) => m.method === 'resolve')!;
    expect(request).toMatchObject({ method: 'resolve', path: 'main.tex', version: v1, params: { item: { label: '\\section', data: 'h-1' } } });
    expect(Object.keys(request.params!)).toEqual(['item']);
    sockets.latest().receive({ type: 'response', requestId: request.requestId, method: 'resolve', version: v1, stale: false, result: { label: '\\section', documentation: 'Starts a section', detail: 'sectioning' } });
    await expect(promise).resolves.toEqual({ documentation: 'Starts a section', detail: 'sectioning' });
  });

  it('RESOLVE_UNAVAILABLE degrades to null instead of throwing', async () => {
    connect(['complete', 'resolve']);
    const adapter = createWsLspAdapter(client);
    const promise = adapter.resolve!({ path: 'main.tex', version: v1 }, { label: 'x', data: 'gone' }, new AbortController().signal);
    const request = sent().find((m) => m.method === 'resolve')!;
    sockets.latest().receive({ type: 'response', requestId: request.requestId, method: 'resolve', version: v1, error: { code: 'RESOLVE_UNAVAILABLE', message: 'expired' } });
    await expect(promise).resolves.toBeNull();
  });

  it('aborting sends a cancel for the in-flight resolve', async () => {
    connect(['complete', 'resolve']);
    const adapter = createWsLspAdapter(client);
    const controller = new AbortController();
    const promise = adapter.resolve!({ path: 'main.tex', version: v1 }, { label: 'x', data: 'h' }, controller.signal);
    const request = sent().find((m) => m.method === 'resolve')!;
    controller.abort();
    await expect(promise).resolves.toBeNull();
    expect(sent().at(-1)).toMatchObject({ method: 'cancel', params: { requestId: request.requestId } });
  });
});
