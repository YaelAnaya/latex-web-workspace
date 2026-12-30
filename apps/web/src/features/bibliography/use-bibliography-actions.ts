import { EditorSelection } from '@codemirror/state';
import { useQueryClient } from '@tanstack/react-query';
import { documentQueryOptions } from '@/features/editor/api';
import { revealLocation, useEditorSessionInstance } from '@/features/editor/editor-context';
import { LANGUAGE_IDS } from '@/features/editor/lib/languages';
import { insertSnippet } from '@/features/editor/lib/insert-snippet';
import { offsetsToRange } from '@/features/editor/lib/positions';
import { citationOptions, formatCitation, styleFromSources, type CiteCommand, type CitationOptions } from './lib/citation';
import { planLibraryLoad, type LoadPlan } from '@/features/library/lib/load-plan';
import type { Deletion } from './lib/move';
import { parseBibtex, type Span } from './lib/parser';

export const ACTION_FAILURE = {
  NO_TEX: 'no-tex',
  READ_ONLY: 'read-only',
  STALE: 'stale',
  OPEN_FAILED: 'open-failed',
  /** The root `.tex` already loads the file, or has no place for the command. */
  NO_PLACE: 'no-place',
} as const;
export type ActionFailure = (typeof ACTION_FAILURE)[keyof typeof ACTION_FAILURE];

/** i18n key of each failure, for the panel's status line. */
export const FAILURE_MESSAGE_KEY = {
  [ACTION_FAILURE.NO_TEX]: 'editor.bibliography.status.no-tex',
  [ACTION_FAILURE.READ_ONLY]: 'editor.bibliography.status.read-only',
  [ACTION_FAILURE.STALE]: 'editor.bibliography.status.stale',
  [ACTION_FAILURE.OPEN_FAILED]: 'editor.bibliography.status.open-failed',
  [ACTION_FAILURE.NO_PLACE]: 'editor.bibliography.status.no-place',
} as const satisfies Record<ActionFailure, string>;

export type ActionResult<T = void> = { ok: true; value: T } | { ok: false; reason: ActionFailure };

const ok = <T,>(value: T): ActionResult<T> => ({ ok: true, value });
const fail = (reason: ActionFailure): ActionResult<never> => ({ ok: false, reason });

export interface BibliographyActions {
  /** Active buffer is a LaTeX file, so a citation can be inserted at its cursor. */
  canCite: () => boolean;
  /** Commands for the loaded packages (natbib/biblatex), best first. */
  citeOptions: () => CitationOptions;
  insertCitation: (key: string, command: CiteCommand) => ActionResult<string>;
  /** The editor refuses edits (recovery, lost session). */
  isReadOnly: () => boolean;
  /** The text of `path` as the editor has it (open buffer, else the saved file); `null` when it cannot be read. */
  readFile: (path: string) => Promise<string | null>;
  /**
   * Deletes `ranges` from `path`'s buffer (opened first if needed) in ONE undoable transaction;
   * the buffer stays unsaved. Refused as stale unless the buffer still reads `expected`.
   */
  removeRanges: (path: string, expected: string, ranges: readonly Deletion[]) => Promise<ActionResult>;
  /** Reveals a range of `path` in the editor (opened first if needed). */
  openRange: (path: string, span: Span) => Promise<ActionResult>;
  /** The BibTeX text of the entry `key` of `path` (open buffer, else the saved file); `null` when it is gone. */
  entryText: (path: string, key: string, near?: number) => Promise<string | null>;
  /**
   * Makes `rootTex` load `pliego.bib` (ADR-0007 §3): opens it and applies ONE undoable edit
   * (`\addbibresource{pliego.bib}` or the `\bibliography{…}` entry). The buffer stays unsaved.
   */
  loadLibraryFile: (rootTex: string, libraryPath?: string) => Promise<ActionResult<LoadPlan>>;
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

  const readFile = async (path: string): Promise<string | null> => {
    const open = session.getText(path);
    if (open !== null) return open;
    try {
      return (await queryClient.fetchQuery({ ...documentQueryOptions(projectId, path), gcTime: 0 })).text.replace(/^\uFEFF/, '');
    } catch {
      return null;
    }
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
    isReadOnly: () => session.isReadOnly(),
    readFile,
    removeRanges: async (path, expected, ranges) => {
      if (session.isReadOnly()) return fail(ACTION_FAILURE.READ_ONLY);
      if (!(await ensureActive(path))) return fail(ACTION_FAILURE.OPEN_FAILED);
      const view = session.getActiveView();
      if (!view || session.getActivePath() !== path || view.state.doc.toString() !== expected) return fail(ACTION_FAILURE.STALE);
      if (ranges.length === 0) return ok(undefined);
      view.dispatch({
        changes: ranges.map(({ from, to }) => ({ from, to })),
        selection: EditorSelection.cursor(Math.min(ranges[0]!.from, view.state.doc.length)),
        scrollIntoView: true,
        userEvent: 'delete',
      });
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
        // No editor reveal handler installed: select the range ourselves.
        session.setSelection(path, range.start, range.end, { scroll: 'center', focus: true });
      }
      return ok(undefined);
    },
    entryText: async (path, key, near = 0) => {
      const text = await readFile(path);
      if (text === null) return null;
      // Re-parse instead of trusting a range from the index: the file may have moved on since.
      const matches = parseBibtex(text).entries.filter((e) => e.key.toLowerCase() === key.toLowerCase());
      const entry = matches.sort((a, b) => Math.abs(a.range.start - near) - Math.abs(b.range.start - near))[0];
      return entry ? text.slice(entry.range.start, entry.range.end) : null;
    },
    loadLibraryFile: async (rootTex, libraryPath) => {
      if (session.isReadOnly()) return fail(ACTION_FAILURE.READ_ONLY);
      if (!(await ensureActive(rootTex))) return fail(ACTION_FAILURE.OPEN_FAILED);
      const view = session.getActiveView();
      if (!view || session.getActivePath() !== rootTex) return fail(ACTION_FAILURE.STALE);
      const plan = planLibraryLoad(view.state.doc.toString(), libraryPath);
      if (!plan) return fail(ACTION_FAILURE.NO_PLACE);
      view.dispatch({
        changes: { from: plan.from, to: plan.to, insert: plan.insert },
        selection: EditorSelection.cursor(plan.from + plan.insert.length),
        scrollIntoView: true,
        userEvent: 'input.insert',
      });
      view.focus();
      return ok(plan);
    },
  };
}
