import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { libraryCompletionSource, type LibraryCompletionHooks } from './completion';

const ITEM = { id: 'r3', citekey: 'turing1950', detail: 'Turing, 1950', info: 'Computing Machinery' };

function hooks(over: Partial<LibraryCompletionHooks> = {}): LibraryCompletionHooks {
  return { section: 'Biblioteca', search: vi.fn(async () => [ITEM]), use: vi.fn(), ...over };
}

async function complete(doc: string, h: LibraryCompletionHooks | null) {
  const state = EditorState.create({ doc, selection: { anchor: doc.length } });
  const source = libraryCompletionSource(() => h);
  return { state, result: (await source(new CompletionContext(state, doc.length, false))) as CompletionResult | null };
}

describe('libraryCompletionSource', () => {
  it('offers library references inside a citation command, searching the typed prefix', async () => {
    const h = hooks();
    const { result } = await complete('Como \\citep[p.~2]{doe2020, tur', h);
    expect(h.search).toHaveBeenCalledWith('tur', expect.any(AbortSignal));
    expect(result!.from).toBe('Como \\citep[p.~2]{doe2020, '.length);
    expect(result!.options).toEqual([expect.objectContaining({ label: 'turing1950', detail: 'Turing, 1950', section: { name: 'Biblioteca', rank: 1 } })]);
  });

  it('stays out of the way outside citations, without hooks, or when nothing matches', async () => {
    const h = hooks();
    expect((await complete('\\ref{fig', h)).result).toBeNull();
    expect(h.search).not.toHaveBeenCalled();
    expect((await complete('\\cite{x', null)).result).toBeNull();
    expect((await complete('\\cite{x', hooks({ search: async () => [] }))).result).toBeNull();
    expect((await complete('\\cite{x', hooks({ search: () => Promise.reject(new Error('offline')) }))).result).toBeNull();
  });

  it('picking one inserts the key and uses the reference in the project', async () => {
    const h = hooks();
    const doc = '\\cite{tu';
    const { state, result } = await complete(doc, h);
    const view = new EditorView({ state, parent: document.body });
    try {
      const option = result!.options[0]!;
      (option.apply as (v: EditorView, c: typeof option, from: number, to: number) => void)(view, option, result!.from, doc.length);
      expect(view.state.doc.toString()).toBe('\\cite{turing1950');
      expect(view.state.selection.main.head).toBe('\\cite{turing1950'.length);
      expect(h.use).toHaveBeenCalledWith(ITEM);
    } finally {
      view.destroy();
    }
  });
});
