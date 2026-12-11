import { CompletionContext, type Completion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocVersion } from '@/lib/api-contract';
import { COMPLETION_TYPES, completionTypeForKind, lspCompletionSource, mapCompletions, nullLspAdapter, type LspAdapter } from './lsp-adapter';
import { fromWireCompletion } from './lsp-ws-adapter';

const v1: DocVersion = { generation: 'g', version: 1 };
const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((v) => v.destroy()));

function apply(view: EditorView, completion: Completion, from: number, to: number) {
  if (typeof completion.apply === 'function') completion.apply(view, completion, from, to);
  else throw new Error('expected apply function');
}

describe('completion mapping (UTF-16 ranges)', () => {
  it('maps wire items: kind, detail, documentation as text, sortText order, filterText', () => {
    const items = [
      fromWireCompletion({ label: '\\thesisTitle', kind: 3, detail: 'macro', documentation: '<b>not html</b>', sortText: '0002' }),
      fromWireCompletion({ label: '\\thesisAuthor', kind: 3, sortText: '0001', filterText: 'thesisAuthor' }),
      fromWireCompletion({ label: 'figure', kind: 7 }),
    ];
    expect(items[0]).toMatchObject({ kind: COMPLETION_TYPES.COMMAND, documentation: '<b>not html</b>' });
    expect(items[2]!.kind).toBe(COMPLETION_TYPES.ENVIRONMENT);
    const state = EditorState.create({ doc: '\\the' });
    const { options } = mapCompletions(state, { items, isIncomplete: false, version: v1 }, 0);
    // sortText 0001 ranks above 0002.
    expect(options[1]!.boost!).toBeGreaterThan(options[0]!.boost!);
    expect(options[1]).toMatchObject({ label: 'thesisAuthor', displayLabel: '\\thesisAuthor' });
    expect(options[0]!.info).toBe('<b>not html</b>'); // string info → rendered as text by CodeMirror
  });

  it('maps LSP kinds to icons', () => {
    expect(completionTypeForKind(18)).toBe(COMPLETION_TYPES.CITATION);
    expect(completionTypeForKind(17)).toBe(COMPLETION_TYPES.FILE);
    expect(completionTypeForKind(9)).toBe(COMPLETION_TYPES.PACKAGE);
    expect(completionTypeForKind(undefined, '\\foo')).toBe(COMPLETION_TYPES.COMMAND);
  });

  it('resolves textEdit ranges in UTF-16 (astral chars before the word) and extends to the live cursor', () => {
    // "😀 " is 3 UTF-16 units; the command starts at character 3.
    const doc = '😀 \\thes';
    const view = new EditorView({ state: EditorState.create({ doc }) });
    views.push(view);
    const list = {
      isIncomplete: false,
      version: v1,
      items: [{ label: '\\thesisTitle', textEdit: { range: { start: { line: 0, character: 3 }, end: { line: 0, character: 8 } }, newText: '\\thesisTitle' } }],
    };
    const { from, options } = mapCompletions(view.state, list, 3);
    expect(from).toBe(3);
    // The user typed one more char before accepting: replaced too.
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'i' } });
    apply(view, options[0]!, from, view.state.doc.length);
    expect(view.state.doc.toString()).toBe('😀 \\thesisTitle');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('falls back to insertText, then label, replacing the typed word', () => {
    const view = new EditorView({ state: EditorState.create({ doc: '\\cite{kn' }) });
    views.push(view);
    const { from, options } = mapCompletions(view.state, { isIncomplete: false, version: v1, items: [{ label: 'knuth84', insertText: 'knuth1984' }] }, 6);
    apply(view, options[0]!, from, 8);
    expect(view.state.doc.toString()).toBe('\\cite{knuth1984');
  });

  it('triggers on \\, { and , while typing, and passes the trigger character', async () => {
    const triggers: (string | undefined)[] = [];
    const adapter: LspAdapter = {
      ...nullLspAdapter,
      complete: async (_doc, _pos, _signal, trigger) => {
        triggers.push(trigger);
        return { items: [{ label: 'x' }], isIncomplete: false, version: v1 };
      },
    };
    const source = lspCompletionSource({ adapter: () => adapter, documentRef: () => ({ path: 'a.tex', version: v1 }) });
    for (const doc of ['\\', '\\cite{', '\\cite{a,']) {
      const result = await source(new CompletionContext(EditorState.create({ doc }), doc.length, false));
      expect(result).not.toBeNull();
    }
    expect(triggers).toEqual(['\\', '{', ',']);
    // Plain space: implicit context without a word or trigger → no request.
    expect(await source(new CompletionContext(EditorState.create({ doc: 'a ' }), 2, false))).toBeNull();
    expect(triggers).toHaveLength(3);
  });

  it('does not request completions when the document has no LSP identity (untrusted / offline)', async () => {
    const source = lspCompletionSource({ adapter: () => nullLspAdapter, documentRef: () => null });
    expect(await source(new CompletionContext(EditorState.create({ doc: '\\sec' }), 4, true))).toBeNull();
  });
});
