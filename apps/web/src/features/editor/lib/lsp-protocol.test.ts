import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import schema from '../../../../../../packages/api-client/lsp.schema.json';
import { isLspPath, parseServerMessage, type LspClientMessage, type LspServerMessage } from './lsp-protocol';

/**
 * Contract test: messages built from the hand-written TS types must validate
 * against packages/api-client/lsp.schema.json (exported by the backend).
 */
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(schema, 'lsp');
const client = ajv.getSchema('lsp#/$defs/LspClientMessage')!;
const server = ajv.getSchema('lsp#/$defs/LspServerMessage')!;

const version = { generation: 'g1-abc', version: 3 };
const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };

const clientSamples: LspClientMessage[] = [
  { requestId: 'c1', method: 'open', path: 'main.tex', version, params: { text: '\\documentclass{article}' } },
  { requestId: 'c2', method: 'change', path: 'main.tex', version, params: { text: 'x' } },
  { requestId: 'c3', method: 'close', path: 'main.tex', version },
  { requestId: 'c4', method: 'save', path: 'main.tex', version },
  { requestId: 'c5', method: 'complete', path: 'main.tex', version, params: { position: { line: 0, character: 1 }, triggerCharacter: '\\' } },
  { requestId: 'c6', method: 'hover', path: 'main.tex', version, params: { position: { line: 0, character: 1 } } },
  { requestId: 'c7', method: 'definition', path: 'main.tex', version, params: { position: { line: 0, character: 1 } } },
  { requestId: 'c8', method: 'references', path: 'main.tex', version, params: { position: { line: 0, character: 1 }, includeDeclaration: true } },
  { requestId: 'c9', method: 'symbols', path: 'main.tex', version, params: {} },
  { requestId: 'c11', method: 'resolve', path: 'main.tex', version, params: { item: { label: '\\section', data: 'h-1' } } },
  { requestId: 'c10', method: 'cancel', params: { requestId: 'c5' } },
];

const serverSamples: LspServerMessage[] = [
  { type: 'response', requestId: 'c5', method: 'complete', version, stale: false, result: { isIncomplete: false, items: [{ label: '\\section', kind: 3, textEdit: { range, newText: '\\section' }, sortText: '0001' }] }, error: null },
  { type: 'response', requestId: 'c5', method: 'complete', version, stale: false, result: { isIncomplete: false, items: [{ label: '\\section', data: 'h-1' }] }, error: null },
  { type: 'response', requestId: 'c11', method: 'resolve', version, stale: false, result: { label: '\\section', documentation: 'Starts a section', detail: 'sectioning' }, error: null },
  { type: 'response', requestId: 'c11', method: 'resolve', version, error: { code: 'RESOLVE_UNAVAILABLE', message: 'expired', retryable: false } },
  { type: 'response', requestId: 'c6', method: 'hover', version, stale: false, result: { contents: '**x**', kind: 'markdown', range } },
  { type: 'response', requestId: 'c7', method: 'definition', version, stale: false, result: [{ path: 'refs.bib', range }] },
  { type: 'response', requestId: 'c9', method: 'symbols', version, stale: false, result: [{ name: 'Intro', kind: 2, range, selectionRange: range, children: [] }] },
  { type: 'response', requestId: 'c8', method: 'references', version, stale: true, result: null },
  { type: 'response', requestId: 'c1', method: 'open', version, error: { code: 'DOCUMENT_TOO_LARGE', message: 'too big', retryable: false } },
  { type: 'diagnostics', path: 'main.tex', version, diagnostics: [{ source: 'lsp', message: 'Undefined', severity: 'error', path: 'main.tex', range, version, stale: false, code: null, tags: ['unnecessary'] }] },
  { type: 'status', state: 'ready', detail: null, serverVersion: '5.21.0', methods: ['complete', 'resolve', 'hover'] },
  { type: 'error', code: 'PROJECT_NOT_TRUSTED', detail: 'trust it' },
];

describe('LSP wire protocol vs lsp.schema.json', () => {
  it.each(clientSamples.map((m) => [m.method, m] as const))('client %s validates', (_name, message) => {
    expect(client(message), JSON.stringify(client.errors)).toBe(true);
  });

  it.each(serverSamples.map((m, i) => [`${m.type}#${i}`, m] as const))('server %s validates', (_name, message) => {
    expect(server(message), JSON.stringify(server.errors)).toBe(true);
    expect(parseServerMessage(JSON.stringify(message))).toEqual(message);
  });

  it('the schema rejects what the client must never send', () => {
    expect(client({ requestId: 'x', method: 'executeCommand', path: 'a.tex', version, params: {} })).toBe(false);
    expect(client({ requestId: 'bad id!', method: 'hover', path: 'a.tex', version, params: { position: { line: 0, character: 0 } } })).toBe(false);
  });

  it('parses only well-formed frames and recognises LSP paths', () => {
    expect(parseServerMessage('not json')).toBeNull();
    expect(parseServerMessage(JSON.stringify({ type: 'response' }))).toBeNull();
    expect(isLspPath('chapters/intro.TEX')).toBe(true);
    expect(isLspPath('refs.bib')).toBe(true);
    expect(isLspPath('figure.png')).toBe(false);
  });
});
