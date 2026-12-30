import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';
import { setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { EditorState, Extension, TransactionSpec } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap, type Tooltip } from '@codemirror/view';
import { problemAt } from './diagnostic-gutter';
import type { DocVersion, Diagnostic, Position, Range } from '@/lib/api-contract';
import { cursorDocs } from './command-docs/cursor-docs';
import { renderDocCard, renderDocInfo } from './command-docs/doc-card';
import { commandAt, lookupCommand, type CommandHit } from './command-docs/index';
import { isCompletableItem } from './completion-filter';
import { renderHoverContent } from './hover-render';
import { offsetToPosition, rangeToOffsets } from './positions';

/**
 * LSP features for CodeMirror (TRD §4), transport-agnostic: the concrete
 * adapter (`createWsLspAdapter`) speaks the bounded RPC over
 * `WS /api/v1/projects/{id}/lsp`. Positions are 0-based UTF-16.
 */

export interface LspDocumentRef {
  path: string;
  version: DocVersion;
}

export const COMPLETION_TYPES = {
  COMMAND: 'command',
  ENVIRONMENT: 'environment',
  LABEL: 'label',
  CITATION: 'citation',
  PACKAGE: 'package',
  FILE: 'file',
  SNIPPET: 'snippet',
  TEXT: 'text',
  KEYWORD: 'keyword',
  CLASS: 'class',
  VARIABLE: 'variable',
  CONSTANT: 'constant',
} as const;
export type CompletionType = (typeof COMPLETION_TYPES)[keyof typeof COMPLETION_TYPES];

export interface LspCompletionItem {
  label: string;
  detail?: string;
  /** Plain text documentation only (sanitised; no HTML). */
  documentation?: string;
  kind?: CompletionType;
  /** Edit to apply (range in the requested version); else `insertText ?? label` replaces the word. */
  textEdit?: { range: Range; newText: string };
  insertText?: string;
  sortText?: string;
  filterText?: string;
  /** Opaque `resolve` handle (never interpreted). */
  data?: string;
}

/** What `resolve` adds to a completion item (sanitised text, never HTML). */
export interface LspResolvedItem {
  documentation?: string;
  detail?: string;
}

export interface LspCompletionList {
  items: LspCompletionItem[];
  isIncomplete: boolean;
  /** Version the response was computed for — stale responses are dropped. */
  version: DocVersion;
}

export interface LspHover {
  /** Sanitised markdown or plain text — rendered as text nodes only. */
  contents: string;
  kind?: 'markdown' | 'plaintext';
  range?: Range;
  version: DocVersion;
}

export interface LspLocation {
  path: string;
  range: Range;
}

export interface LspSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: Range;
  selectionRange: Range;
  children: LspSymbol[];
}

export interface LspAdapter {
  complete(doc: LspDocumentRef, position: Position, signal: AbortSignal, triggerCharacter?: string): Promise<LspCompletionList | null>;
  /** Whether `resolve` can be used right now (the server advertised it). Absent = no. */
  supportsResolve?(): boolean;
  /** Lazy documentation for one completion item; `null` when unavailable, expired or cancelled. */
  resolve?(doc: LspDocumentRef, item: { label: string; data: string }, signal: AbortSignal): Promise<LspResolvedItem | null>;
  hover(doc: LspDocumentRef, position: Position, signal: AbortSignal): Promise<LspHover | null>;
  definition(doc: LspDocumentRef, position: Position, signal: AbortSignal): Promise<LspLocation[]>;
  references(doc: LspDocumentRef, position: Position, signal: AbortSignal): Promise<LspLocation[]>;
  symbols?(doc: LspDocumentRef, signal: AbortSignal): Promise<{ symbols: LspSymbol[]; version: DocVersion } | null>;
}

/** Adapter used while LSP is unavailable: never invents results. */
export const nullLspAdapter: LspAdapter = {
  complete: async () => null,
  hover: async () => null,
  definition: async () => [],
  references: async () => [],
  symbols: async () => null,
};

/** Card for something of the document that Pliego knows better than the server (a citation of the library). */
export interface HoverCard {
  from: number;
  to: number;
  dom: HTMLElement;
}

export interface LspBindingOptions {
  /** Asked before the server; null leaves the hover to it. */
  hoverCard?: (state: EditorState, pos: number) => Promise<HoverCard | null> | null;
  adapter: () => LspAdapter;
  /** Current document identity for the editor state (path + generation/version). */
  documentRef: (state: EditorState) => LspDocumentRef | null;
  /** Wait before a `resolve` request so arrowing through the list does not fire one per row (ms; default 100). */
  resolveDelayMs?: number;
  /** Called with the definition locations and the origin of the jump. */
  onDefinition?: (locations: LspLocation[], origin: LspLocation) => void;
  onReferences?: (locations: LspLocation[], origin: LspLocation) => void;
}

/** Characters that open the completion list while typing (`\cmd`, `\cite{`, `\cite{a,`). */
export const COMPLETION_TRIGGERS = ['\\', '{', ','] as const;

export function sameVersion(a: DocVersion, b: DocVersion): boolean {
  return a.generation === b.generation && a.version === b.version;
}

function abortOnCancel(context: CompletionContext): AbortSignal {
  const controller = new AbortController();
  context.addEventListener('abort', () => controller.abort());
  return controller.signal;
}

/** LSP CompletionItemKind → CodeMirror completion type (icon class). */
export function completionTypeForKind(kind: number | null | undefined, label = ''): CompletionType {
  switch (kind) {
    case 2: // Method
    case 3: // Function
      return COMPLETION_TYPES.COMMAND;
    case 4: // Constructor
    case 7: // Class
      return label.startsWith('\\') ? COMPLETION_TYPES.COMMAND : COMPLETION_TYPES.ENVIRONMENT;
    case 9: // Module
      return COMPLETION_TYPES.PACKAGE;
    case 10: // Property
    case 12: // Value
      return COMPLETION_TYPES.LABEL;
    case 14: // Keyword
      return COMPLETION_TYPES.KEYWORD;
    case 15: // Snippet
      return COMPLETION_TYPES.SNIPPET;
    case 17: // File
    case 19: // Folder
      return COMPLETION_TYPES.FILE;
    case 18: // Reference
      return COMPLETION_TYPES.CITATION;
    case 6: // Variable
      return COMPLETION_TYPES.VARIABLE;
    case 21: // Constant
      return COMPLETION_TYPES.CONSTANT;
    default:
      return label.startsWith('\\') ? COMPLETION_TYPES.COMMAND : COMPLETION_TYPES.TEXT;
  }
}

/** Boost in [-99, 99] that preserves the server's `sortText` order among equal matches. */
function boostsBySortText(items: readonly LspCompletionItem[]): number[] {
  const order = items.map((item, index) => ({ index, key: item.sortText ?? item.label })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index));
  const boosts = new Array<number>(items.length).fill(0);
  const n = order.length;
  order.forEach((entry, rank) => {
    boosts[entry.index] = n <= 1 ? 0 : Math.round(99 - (198 * rank) / (n - 1));
  });
  return boosts;
}

/** Loads resolve data for one item; `undefined` = cancelled (the selection moved), `null` = nothing to add. */
export type ResolveLoader = (item: LspCompletionItem) => Promise<LspResolvedItem | null | undefined>;

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Lazy `resolve` for the completion info pane. One request at a time: asking
 * for another item (the selection moved) aborts the pending one, which
 * resolves `undefined` so a late response can never replace the pane of the
 * newly selected item. Results (including "nothing") are cached per item for
 * the lifetime of the list.
 */
export function createResolveLoader(resolve: (item: LspCompletionItem, signal: AbortSignal) => Promise<LspResolvedItem | null>, delayMs = 100): ResolveLoader {
  let active: AbortController | null = null;
  const cache = new Map<LspCompletionItem, LspResolvedItem | null>();
  return async (item) => {
    active?.abort();
    active = null;
    if (cache.has(item)) return cache.get(item) ?? null;
    const controller = new AbortController();
    active = controller;
    try {
      if (delayMs > 0) await delay(delayMs, controller.signal);
      const resolved = await resolve(item, controller.signal);
      if (controller.signal.aborted) return undefined;
      cache.set(item, resolved);
      return resolved;
    } catch {
      // Aborted, or a transport error: fall back to what `complete` carried (not cached: may be transient).
      return controller.signal.aborted ? undefined : null;
    } finally {
      if (active === controller) active = null;
    }
  };
}

/** Info pane for an item: resolved text rendered by the safe hover renderer (text nodes only). */
export function renderCompletionInfo(item: LspCompletionItem, resolved: LspResolvedItem | null): HTMLElement | null {
  const documentation = resolved?.documentation ?? item.documentation;
  const detail = resolved?.detail && resolved.detail !== item.detail ? resolved.detail : undefined;
  if (!documentation && !detail) return null;
  const root = document.createElement('div');
  root.className = 'cm-lsp-completion-info';
  if (detail) root.appendChild(renderHoverContent(detail, 'plaintext'));
  if (documentation) root.appendChild(renderHoverContent(documentation, 'markdown'));
  return root;
}

/**
 * Converts an LSP completion list to CodeMirror options. Text edits are
 * resolved against `doc` (the version the response was computed for); the
 * edit's end is extended to the live cursor at apply time so characters typed
 * after the request are replaced too.
 */
export function mapCompletions(
  state: EditorState,
  list: LspCompletionList,
  fallbackFrom: number,
  loadResolve?: ResolveLoader,
): { from: number; options: Completion[] } {
  const doc = state.doc;
  const boosts = boostsBySortText(list.items);
  let from = fallbackFrom;
  const firstEdit = list.items.find((item) => item.textEdit)?.textEdit;
  if (firstEdit) from = rangeToOffsets(doc, firstEdit.range).from;
  const options = list.items.map((item, index) => {
    const display = item.label;
    const completion: Completion = { label: item.filterText ?? item.label, type: item.kind ?? COMPLETION_TYPES.TEXT, boost: boosts[index] ?? 0 };
    if (completion.label !== display) completion.displayLabel = display;
    if (item.detail) completion.detail = item.detail;
    if (item.data && loadResolve) {
      // Lazy: CodeMirror calls `info` when the row is selected; a cancelled load resolves null (no pane).
      completion.info = async () => {
        const resolved = await loadResolve(item);
        return resolved === undefined ? null : renderCompletionInfo(item, resolved);
      };
    } else if (item.documentation) completion.info = item.documentation; // string → rendered as text by CodeMirror
    // Commands the server leaves undocumented get the catalogue's signature + summary.
    const catalogued = item.kind === COMPLETION_TYPES.COMMAND ? lookupCommand(item.label) : null;
    if (catalogued && !item.documentation) {
      const lspInfo = completion.info;
      completion.info =
        typeof lspInfo === 'function'
          ? async (c) => (await lspInfo(c)) ?? renderDocInfo(catalogued)
          : () => renderDocInfo(catalogued);
    }
    const editFrom = item.textEdit ? rangeToOffsets(doc, item.textEdit.range).from : null;
    const newText = item.textEdit?.newText ?? item.insertText ?? item.label;
    completion.apply = (view, _completion, applyFrom, applyTo) => {
      const start = Math.min(editFrom ?? applyFrom, view.state.doc.length);
      const editEnd = item.textEdit ? rangeToOffsets(view.state.doc, item.textEdit.range).to : applyTo;
      const end = Math.max(applyTo, Math.min(editEnd, view.state.doc.length), start);
      view.dispatch({
        changes: { from: start, to: end, insert: newText },
        selection: { anchor: start + newText.length },
        userEvent: 'input.complete',
        scrollIntoView: true,
      });
    };
    return completion;
  });
  return { from: Math.min(from, doc.length), options };
}

export function lspCompletionSource(options: LspBindingOptions): CompletionSource {
  return async (context): Promise<CompletionResult | null> => {
    const ref = options.documentRef(context.state);
    if (!ref) return null;
    const word = context.matchBefore(/\\?[\w@:*-]*/);
    const before = context.pos > 0 ? context.state.sliceDoc(context.pos - 1, context.pos) : '';
    const trigger = (COMPLETION_TRIGGERS as readonly string[]).includes(before) ? before : undefined;
    if (!context.explicit && !trigger && (!word || word.from === word.to)) return null;
    const list = await options
      .adapter()
      .complete(ref, offsetToPosition(context.state.doc, context.pos), abortOnCancel(context), trigger);
    // Drop stale responses (TRD §4): the buffer moved on while we waited.
    const current = options.documentRef(context.state);
    if (!list || context.aborted || !current || !sameVersion(list.version, current.version)) return null;
    const items = list.items.filter(isCompletableItem);
    if (items.length === 0) return null;
    const adapter = options.adapter();
    const loadResolve =
      adapter.resolve && adapter.supportsResolve?.()
        ? createResolveLoader(
            (item, signal) => (adapter.resolve && item.data ? adapter.resolve(ref, { label: item.label, data: item.data }, signal) : Promise.resolve(null)),
            options.resolveDelayMs,
          )
        : undefined;
    const { from, options: completions } = mapCompletions(context.state, { ...list, items }, word?.from ?? context.pos, loadResolve);
    return { from, options: completions, validFor: list.isIncomplete ? undefined : /^\\?[\w@:*-]*$/ };
  };
}

function docTooltip(hit: CommandHit): Tooltip {
  return {
    pos: hit.from,
    end: hit.to,
    above: true,
    create: (view) => ({ dom: renderDocCard(hit.doc, { argIndex: hit.argIndex, view }, view.dom.ownerDocument) }),
  };
}

/**
 * Hover: the catalogue card on a command name (no request); inside an
 * argument the LSP wins when it has something (citation entries, labels,
 * packages), else the card explains the argument. Works without the LSP.
 */
export function lspHover(options: LspBindingOptions): Extension {
  return hoverTooltip(async (view, pos): Promise<Tooltip | null> => {
    // Over a problem's range the problem card answers (lib/diagnostic-gutter): one card at a time.
    if (problemAt(view.state, pos)) return null;
    const hit = commandAt(view.state, pos);
    if (hit && hit.argIndex === -1) return docTooltip(hit);
    const asked = view.state.doc;
    const card = await options.hoverCard?.(view.state, pos)?.catch(() => null);
    if (card && view.state.doc === asked) return { pos: card.from, end: card.to, above: true, create: () => ({ dom: card.dom }) };
    const ref = options.documentRef(view.state);
    if (ref) {
      const controller = new AbortController();
      const hover = await options.adapter().hover(ref, offsetToPosition(view.state.doc, pos), controller.signal).catch(() => null);
      const current = options.documentRef(view.state);
      if (hover && hover.contents.trim() && current && sameVersion(hover.version, current.version)) {
        const range = hover.range ? rangeToOffsets(view.state.doc, hover.range) : { from: pos, to: pos };
        return {
          pos: range.from,
          end: range.to,
          above: true,
          create: () => ({ dom: renderHoverContent(hover.contents, hover.kind ?? 'plaintext', view.dom.ownerDocument) }),
        };
      }
    }
    return hit ? docTooltip(hit) : null;
  });
}

type NavigationKind = 'definition' | 'references';

function navigate(options: LspBindingOptions, view: EditorView, kind: NavigationKind, offset: number): boolean {
  const ref = options.documentRef(view.state);
  if (!ref) return false;
  const position = offsetToPosition(view.state.doc, offset);
  const origin: LspLocation = { path: ref.path, range: { start: position, end: position } };
  const controller = new AbortController();
  const adapter = options.adapter();
  void (kind === 'definition' ? adapter.definition : adapter.references)
    .call(adapter, ref, position, controller.signal)
    .then((locations) => (kind === 'definition' ? options.onDefinition : options.onReferences)?.(locations, origin))
    .catch(() => undefined);
  return true;
}

function navigationKeymap(options: LspBindingOptions): Extension {
  const run = (kind: NavigationKind) => (view: EditorView) => navigate(options, view, kind, view.state.selection.main.head);
  return keymap.of([
    { key: 'F12', run: run('definition'), preventDefault: true },
    { key: 'Shift-F12', run: run('references'), preventDefault: true },
  ]);
}

/**
 * Cmd/Ctrl+click → go to definition. (Alt+click is reserved for PDF inverse
 * sync in the viewer, UX brief §5.) Handled on mousedown so CodeMirror does
 * not add a secondary cursor.
 */
function definitionOnModClick(options: LspBindingOptions): Extension {
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const mod = isMac ? event.metaKey : event.ctrlKey;
      if (!mod || event.button !== 0 || event.altKey || event.shiftKey) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return false;
      event.preventDefault();
      view.dispatch({ selection: { anchor: pos } });
      return navigate(options, view, 'definition', pos);
    },
  });
}

/** All LSP-backed extensions for one editor; `extraSources` complete alongside the LSP. */
export function lspExtensions(options: LspBindingOptions, extraSources: readonly CompletionSource[] = []): Extension {
  return [
    autocompletion({ override: [lspCompletionSource(options), ...extraSources], activateOnTyping: true, icons: true }),
    lspHover(options),
    cursorDocs(),
    navigationKeymap(options),
    definitionOnModClick(options),
  ];
}

const SEVERITY: Record<Diagnostic['severity'], CmDiagnostic['severity']> = {
  error: 'error',
  warning: 'warning',
  info: 'info',
  hint: 'hint',
};

/** What the editor's problem card needs beyond CodeMirror's own diagnostic fields. */
export interface DiagnosticMeta {
  origin: Diagnostic['source'];
  stale: boolean;
  tool: string | null;
  raw: string | null;
  /** False when the diagnostic had no range and was pinned to the first line. */
  located: boolean;
}

export interface EditorCmDiagnostic extends CmDiagnostic {
  meta?: DiagnosticMeta;
}

/** Diagnostics → CodeMirror lint entries, clamped to the current document. */
export function toCmDiagnostics(state: EditorState, diagnostics: readonly Diagnostic[]): EditorCmDiagnostic[] {
  const doc = state.doc;
  return diagnostics.map((d) => {
    const { from, to } = d.range ? rangeToOffsets(doc, d.range) : { from: 0, to: Math.min(doc.line(1).to, doc.length) };
    return {
      from,
      to: Math.max(from, to),
      severity: SEVERITY[d.severity],
      source: d.stale ? `${d.source} (stale)` : d.source,
      message: d.message,
      meta: { origin: d.source, stale: d.stale, tool: d.tool ?? null, raw: d.raw ?? null, located: !!d.range },
    };
  });
}

/**
 * Converts pushed diagnostics (LSP or build) into a CodeMirror transaction.
 * Diagnostics without a range are attached to the first line so they stay
 * visible; positions are clamped to the current document.
 */
export function diagnosticsTransaction(state: EditorState, diagnostics: readonly Diagnostic[]): TransactionSpec {
  return setDiagnostics(state, toCmDiagnostics(state, diagnostics));
}
