import type { DocVersion } from '@/lib/api-contract';
import { completionTypeForKind, type LspAdapter, type LspCompletionItem, type LspLocation, type LspResolvedItem, type LspSymbol } from './lsp-adapter';
import type { LspClient, LspRequestResult } from './lsp-client';
import { LSP_METHODS, type WireCompletionItem, type WireCompletionResult, type WireDocumentSymbol, type WireHover, type WireLocation } from './lsp-protocol';

/** Maps a wire completion item to the editor-facing shape. */
export function fromWireCompletion(item: WireCompletionItem): LspCompletionItem {
  const out: LspCompletionItem = { label: item.label, kind: completionTypeForKind(item.kind, item.label) };
  if (item.detail) out.detail = item.detail;
  if (item.documentation) out.documentation = item.documentation;
  if (item.textEdit) out.textEdit = { range: item.textEdit.range, newText: item.textEdit.newText };
  if (item.insertText) out.insertText = item.insertText;
  if (item.sortText) out.sortText = item.sortText;
  if (item.filterText) out.filterText = item.filterText;
  if (item.data) out.data = item.data;
  return out;
}

export function fromWireSymbol(symbol: WireDocumentSymbol): LspSymbol {
  const out: LspSymbol = {
    name: symbol.name,
    kind: symbol.kind,
    range: symbol.range,
    selectionRange: symbol.selectionRange,
    children: (symbol.children ?? []).map(fromWireSymbol),
  };
  if (symbol.detail) out.detail = symbol.detail;
  return out;
}

const locations = (value: unknown): LspLocation[] =>
  Array.isArray(value) ? (value as WireLocation[]).map((l) => ({ path: l.path, range: l.range })) : [];

/** Resolves to null for errors/stale results — the editor simply shows nothing. */
async function attempt<T>(promise: Promise<LspRequestResult<T>>): Promise<{ result: T; version: DocVersion } | null> {
  try {
    const response = await promise;
    if (response.stale || response.result === null || !response.version) return null;
    return { result: response.result, version: response.version };
  } catch {
    return null;
  }
}

/** `LspAdapter` over the WS client. Requests use the client's current version for the path. */
export function createWsLspAdapter(client: LspClient): LspAdapter {
  return {
    async complete(doc, position, signal, triggerCharacter) {
      const params: Record<string, unknown> = { position };
      if (triggerCharacter) params.triggerCharacter = triggerCharacter;
      const response = await attempt(client.request<WireCompletionResult>('complete', doc.path, params, signal));
      if (!response) return null;
      return { isIncomplete: response.result.isIncomplete, items: response.result.items.map(fromWireCompletion), version: response.version };
    },
    supportsResolve: () => client.supportsMethod(LSP_METHODS.RESOLVE),
    async resolve(doc, item, signal) {
      // RESOLVE_UNAVAILABLE (expired handle, server without support), aborts and stale results all
      // resolve to null: the popup keeps whatever `complete` already carried.
      const response = await attempt(client.request<WireCompletionItem>('resolve', doc.path, { item: { label: item.label, data: item.data } }, signal));
      if (!response || typeof response.result !== 'object') return null;
      const out: LspResolvedItem = {};
      if (response.result.documentation) out.documentation = response.result.documentation;
      if (response.result.detail) out.detail = response.result.detail;
      return out;
    },
    async hover(doc, position, signal) {
      const response = await attempt(client.request<WireHover>('hover', doc.path, { position }, signal));
      if (!response) return null;
      const hover = response.result;
      return { contents: hover.contents, kind: hover.kind, ...(hover.range ? { range: hover.range } : {}), version: response.version };
    },
    async definition(doc, position, signal) {
      const response = await attempt(client.request<WireLocation[]>('definition', doc.path, { position }, signal));
      return response ? locations(response.result) : [];
    },
    async references(doc, position, signal) {
      const response = await attempt(client.request<WireLocation[]>('references', doc.path, { position, includeDeclaration: true }, signal));
      return response ? locations(response.result) : [];
    },
    async symbols(doc, signal) {
      const response = await attempt(client.request<WireDocumentSymbol[]>('symbols', doc.path, {}, signal));
      if (!response || !Array.isArray(response.result)) return null;
      return { symbols: response.result.map(fromWireSymbol), version: response.version };
    },
  };
}
