import type { DocVersion, Range } from '@/lib/api-contract';

/**
 * Wire types for `WS /api/v1/projects/{id}/lsp`, hand-written to match
 * `packages/api-client/lsp.schema.json` (protocol v1). `lsp-protocol.test.ts`
 * validates samples built from these types against that schema, so drift
 * fails CI.
 */

export const LSP_PROTOCOL_VERSION = 1;
export const LSP_MAX_IN_FLIGHT = 16;
export const LSP_MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

/** Extensions the server accepts (others never open on the LSP socket). */
export const LSP_EXTENSIONS = ['.tex', '.bib', '.sty', '.cls', '.ltx', '.dtx'] as const;

export function isLspPath(path: string): boolean {
  const lower = path.toLowerCase();
  return LSP_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export const LSP_METHODS = {
  OPEN: 'open',
  CHANGE: 'change',
  CLOSE: 'close',
  SAVE: 'save',
  COMPLETE: 'complete',
  RESOLVE: 'resolve',
  HOVER: 'hover',
  DEFINITION: 'definition',
  REFERENCES: 'references',
  SYMBOLS: 'symbols',
  CANCEL: 'cancel',
} as const;
export type LspMethod = (typeof LSP_METHODS)[keyof typeof LSP_METHODS];

export const LSP_STATES = {
  STARTING: 'starting',
  READY: 'ready',
  RESTARTING: 'restarting',
  STOPPED: 'stopped',
  DISABLED: 'disabled',
} as const;
export type LspServerState = (typeof LSP_STATES)[keyof typeof LSP_STATES];

export interface WirePosition {
  line: number;
  character: number;
}

/* ---------- client → server ---------- */

interface DocumentRequestBase {
  requestId: string;
  path: string;
  version: DocVersion;
}

export interface OpenRequest extends DocumentRequestBase {
  method: 'open';
  params: { text: string };
}
export interface ChangeRequest extends DocumentRequestBase {
  method: 'change';
  params: { text: string };
}
export interface CloseRequest {
  requestId: string;
  method: 'close';
  path: string;
  version?: DocVersion | null;
  params?: Record<string, never>;
}
export interface SaveRequest extends DocumentRequestBase {
  method: 'save';
  params?: Record<string, never>;
}
export interface CompleteRequest extends DocumentRequestBase {
  method: 'complete';
  params: { position: WirePosition; triggerCharacter?: string | null };
}
/** `item.data` is the opaque handle of a `complete` item; only sent when the status `methods` list `resolve`. */
export interface ResolveRequest extends DocumentRequestBase {
  method: 'resolve';
  params: { item: { label: string; data: string } };
}
export interface HoverRequest extends DocumentRequestBase {
  method: 'hover';
  params: { position: WirePosition };
}
export interface DefinitionRequest extends DocumentRequestBase {
  method: 'definition';
  params: { position: WirePosition };
}
export interface ReferencesRequest extends DocumentRequestBase {
  method: 'references';
  params: { position: WirePosition; includeDeclaration?: boolean };
}
export interface SymbolsRequest extends DocumentRequestBase {
  method: 'symbols';
  params?: Record<string, never>;
}
export interface CancelRequest {
  requestId: string;
  method: 'cancel';
  params: { requestId: string };
}

export type LspClientMessage =
  | OpenRequest
  | ChangeRequest
  | CloseRequest
  | SaveRequest
  | CompleteRequest
  | ResolveRequest
  | HoverRequest
  | DefinitionRequest
  | ReferencesRequest
  | SymbolsRequest
  | CancelRequest;

/* ---------- results ---------- */

export interface WireTextEdit {
  range: Range;
  newText: string;
}

export interface WireCompletionItem {
  label: string;
  /** LSP CompletionItemKind (1..25). */
  kind?: number | null;
  detail?: string | null;
  /** Sanitised markdown/plain text — render as text. */
  documentation?: string | null;
  textEdit?: WireTextEdit | null;
  insertText?: string | null;
  sortText?: string | null;
  filterText?: string | null;
  /** Opaque handle for `resolve` (session-scoped, may expire). Never interpreted by the client. */
  data?: string | null;
}

export interface WireCompletionResult {
  isIncomplete: boolean;
  items: WireCompletionItem[];
}

export interface WireHover {
  /** Sanitised markdown (no HTML, links/images flattened). */
  contents: string;
  kind: 'markdown' | 'plaintext';
  range?: Range | null;
}

export interface WireLocation {
  path: string;
  range: Range;
}

export interface WireDocumentSymbol {
  name: string;
  detail?: string | null;
  /** LSP SymbolKind. */
  kind: number;
  range: Range;
  selectionRange: Range;
  children?: WireDocumentSymbol[];
}

export interface WireCancelResult {
  cancelled: boolean;
}

export type WireResult = WireCompletionResult | WireCompletionItem | WireHover | WireLocation[] | WireDocumentSymbol[] | WireCancelResult | null;

/* ---------- server → client ---------- */

/** Error codes the client reacts to specifically. */
export const LSP_ERROR_CODES = { RESOLVE_UNAVAILABLE: 'RESOLVE_UNAVAILABLE' } as const;

export interface WireError {
  code: string;
  message: string;
  retryable?: boolean;
}

export interface LspResponseMessage {
  type: 'response';
  requestId: string;
  method?: LspMethod | null;
  version?: DocVersion | null;
  stale?: boolean;
  result?: WireResult;
  error?: WireError | null;
}

export interface WireDiagnostic {
  source: 'lsp';
  message: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  path: string;
  range: Range;
  version?: DocVersion | null;
  stale?: boolean;
  code?: string | null;
  tags?: ('unnecessary' | 'deprecated')[];
}

export interface LspDiagnosticsMessage {
  type: 'diagnostics';
  path: string;
  version?: DocVersion | null;
  diagnostics: WireDiagnostic[];
}

export interface LspStatusMessage {
  type: 'status';
  state: LspServerState;
  detail?: string | null;
  serverVersion?: string | null;
  methods?: LspMethod[];
}

export interface LspProtocolErrorMessage {
  type: 'error';
  code: string;
  detail: string;
}

export type LspServerMessage = LspResponseMessage | LspDiagnosticsMessage | LspStatusMessage | LspProtocolErrorMessage;

/** Narrow, non-throwing parser for server frames. */
export function parseServerMessage(raw: unknown): LspServerMessage | null {
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const type = (value as { type?: unknown }).type;
  if (type === 'response' && typeof (value as { requestId?: unknown }).requestId === 'string') return value as LspResponseMessage;
  if (type === 'diagnostics' && typeof (value as { path?: unknown }).path === 'string' && Array.isArray((value as { diagnostics?: unknown }).diagnostics))
    return value as LspDiagnosticsMessage;
  if (type === 'status' && typeof (value as { state?: unknown }).state === 'string') return value as LspStatusMessage;
  if (type === 'error') return value as LspProtocolErrorMessage;
  return null;
}
