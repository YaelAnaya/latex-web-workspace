import { EditorSelection } from '@codemirror/state';
import { useQueryClient } from '@tanstack/react-query';
import { documentQueryOptions } from '@/features/editor/api';
import { revealLocation, useEditorSessionInstance } from '@/features/editor/editor-context';
import { LANGUAGE_IDS } from '@/features/editor/lib/languages';
import { insertSnippet } from '@/features/editor/lib/insert-snippet';
import { offsetsToRange } from '@/features/editor/lib/positions';
import { citationOptions, formatCitation, styleFromSources, type CiteCommand, type CitationOptions } from './lib/citation';
import { planEntryInsertion } from './lib/new-entry';
import type { Span } from './lib/parser';

export const ACTION_FAILURE = {
  NO_TEX: 'no-tex',
  READ_ONLY: 'read-only',
  STALE: 'stale',
  OPEN_FAILED: 'open-failed',
} as const;
export type ActionFailure = (typeof ACTION_FAILURE)[keyof typeof ACTION_FAILURE];

export type ActionResult<T = void> = { ok: true; value: T } | { ok: false; reason: ActionFailure };

const ok = <T,>(value: T): ActionResult<T> => ({ ok: true, value });
const fail = (reason: ActionFailure): ActionResult<never> => ({ ok: false, reason });

export interface BibliographyActions {
  /** Active buffer is a LaTeX file, so a citation can be inserted at its cursor. */
  canCite: () => boolean;
  /** Commands for the loaded packages (natbib/biblatex), best first. */
  citeOptions: () => CitationOptions;
  insertCitation: (key: string, command: CiteCommand) => ActionResult<string>;
  /** Appends `entryText` at the end of `path`'s buffer (opened first if needed) in one transaction. */
  appendEntry: (path: string, entryText: string) => Promise<ActionResult>;
  /** Reveals a range of `path` in the editor (opened first if needed). */
  openRange: (path: string, span: Span) => Promise<ActionResult>;
}

export function useBibliographyActions(projectId: string): BibliographyActions {
  const session = useEditorSessionInstance();
  const queryClient = useQueryClient();

  /** Opens (fetching from disk) and activates `path`; the editor session owns the text afterwards. */
  const ensureActive = async (path: string): Promise<boolean> => {
    try {
      if (session.has(path)) session.activate(path);
      else session.open(await queryClient.fetchQuery({ ...documentQueryOptions(projectId, path), gcTime: 0 }));
    } catch {
      return false;
    }
    return session.getActivePath() === path && session.getActiveView() !== null;
  };

  const activeIsLatex = (): boolean => {
    const path = session.getActivePath();
    return path !== null && session.getActiveView() !== null && session.getSnapshot().tabs.find((t) => t.path === path)?.languageId === LANGUAGE_IDS.LATEX;
  };

  return {
    canCite: activeIsLatex,
    citeOptions: () => {
      const active = session.getActivePath();
      const latexPaths = session
        .getSnapshot()
        .tabs.filter((t) => t.languageId === LANGUAGE_IDS.LATEX)
        .map((t) => t.path)
        .sort((a, b) => Number(b === active) - Number(a === active));
      return citationOptions(styleFromSources(latexPaths.map((p) => session.getText(p) ?? '')));
    },
    insertCitation: (key, command) => {
      const view = session.getActiveView();
      if (!view || !activeIsLatex()) return fail(ACTION_FAILURE.NO_TEX);
      if (session.isReadOnly()) return fail(ACTION_FAILURE.READ_ONLY);
      const at = view.state.selection.main.to;
      const text = formatCitation(command, [key]);
      const result = insertSnippet(view, { from: at, to: at, text });
      return result.ok ? ok(text) : fail(ACTION_FAILURE.STALE);
    },
    appendEntry: async (path, entryText) => {
      if (session.isReadOnly()) return fail(ACTION_FAILURE.READ_ONLY);
      if (!(await ensureActive(path))) return fail(ACTION_FAILURE.OPEN_FAILED);
      const view = session.getActiveView();
      if (!view || session.getActivePath() !== path) return fail(ACTION_FAILURE.STALE);
      const doc = view.state.doc;
      const plan = planEntryInsertion({ length: doc.length, tail: doc.sliceString(Math.max(0, doc.length - 2)) }, entryText);
      view.dispatch({
        changes: { from: plan.from, insert: plan.insert },
        selection: EditorSelection.cursor(plan.entryEnd),
        scrollIntoView: true,
        userEvent: 'input.insert',
      });
      view.focus();
      return ok(undefined);
    },
    openRange: async (path, span) => {
      if (!(await ensureActive(path))) return fail(ACTION_FAILURE.OPEN_FAILED);
      const state = session.getState(path);
      if (!state) return fail(ACTION_FAILURE.OPEN_FAILED);
      const length = state.doc.length;
      const from = Math.min(span.start, length);
      const to = Math.min(Math.max(span.end, from), length);
      const range = offsetsToRange(state.doc, from, to);
      if (!(await revealLocation({ path, range }))) {
        // No workspace reveal handler installed: select the range ourselves.
        session.setSelection(path, range.start, range.end, { scroll: 'center', focus: true });
      }
      return ok(undefined);
    },
  };
}
