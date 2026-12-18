import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { EditorSelection } from '@codemirror/state';

/** A library reference offered inside a citation command. */
export interface LibraryCompletionItem {
  id: string;
  citekey: string;
  /** Short line under the key (authors, year). */
  detail: string;
  /** Title, shown in the info pane. */
  info: string;
}

/** Late-bound from React: where to search and what to do once a reference is picked. */
export interface LibraryCompletionHooks {
  /** Library references matching the typed prefix that the project does not already know. */
  search: (prefix: string, signal: AbortSignal) => Promise<LibraryCompletionItem[]>;
  /** The reference was cited: use it in the project (regenerates `pliego.bib`). */
  use: (item: LibraryCompletionItem) => void;
  /** Section heading of these options in the completion list. */
  section: string;
}

/**
 * The key being typed inside a citation command (`\cite{`, `\citep[p.~2]{a,`, `\parencite*{`…):
 * group 1 is the partial key before the cursor.
 */
const CITE_ARGUMENT = /\\[A-Za-z]*cite[A-Za-z]*\*?\s*(?:\[[^\]\n]*\]\s*){0,2}\{(?:[^{}\n]*,)?\s*([^,{}\s]*)$/;

/** The partial key before the cursor when it sits inside a citation command's key list, else `null`. */
export function citationPrefix(lineBefore: string): string | null {
  return CITE_ARGUMENT.exec(lineBefore)?.[1] ?? null;
}

function abortSignal(context: CompletionContext): AbortSignal {
  const controller = new AbortController();
  context.addEventListener('abort', () => controller.abort());
  return controller.signal;
}

/**
 * Completion of library references inside `\cite{…}`, next to TexLab's (which only knows the
 * project's `.bib` files and `pliego.bib`). Picking one inserts the key and uses the reference in the
 * project (ADR-0007 §3: citing from the completion links it).
 */
export function libraryCompletionSource(getHooks: () => LibraryCompletionHooks | null): CompletionSource {
  return async (context): Promise<CompletionResult | null> => {
    const hooks = getHooks();
    if (!hooks) return null;
    const line = context.state.doc.lineAt(context.pos);
    const prefix = citationPrefix(context.state.sliceDoc(line.from, context.pos));
    if (prefix === null) return null;
    let items: LibraryCompletionItem[];
    try {
      items = await hooks.search(prefix, abortSignal(context));
    } catch {
      return null;
    }
    if (context.aborted || items.length === 0) return null;
    const section = { name: hooks.section, rank: 1 };
    const options: Completion[] = items.map((item) => ({
      label: item.citekey,
      detail: item.detail,
      info: item.info || undefined,
      type: 'library',
      section,
      boost: -1,
      apply: (view, completion, from, to) => {
        view.dispatch({
          changes: { from, to, insert: item.citekey },
          selection: EditorSelection.cursor(from + item.citekey.length),
          annotations: pickedCompletion.of(completion),
          userEvent: 'input.complete',
          scrollIntoView: true,
        });
        hooks.use(item);
      },
    }));
    return { from: context.pos - prefix.length, options };
  };
}
