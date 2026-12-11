import { EditorSelection, type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** Characters of surrounding text captured to detect edits next to an empty range. */
const CONTEXT_CHARS = 24;

/**
 * Frozen description of a document range: its position and what it held when
 * a builder dialog opened. `expectedBefore`/`expectedAfter` make the guard
 * meaningful for empty ranges (plain cursor insertion), where the range text
 * alone ('') can never differ.
 */
export interface RangeGuard {
  from: number;
  to: number;
  expectedText: string;
  expectedBefore: string;
  expectedAfter: string;
}

export interface SnippetInsertion {
  from: number;
  to: number;
  text: string;
  /** When present, the insertion is refused unless the range still holds exactly this text. */
  expectedText?: string;
  /** Optional text that must still precede `from` (suffix comparison). */
  expectedBefore?: string;
  /** Optional text that must still follow `to` (prefix comparison). */
  expectedAfter?: string;
}

export const INSERT_FAILURE = { STALE: 'stale', OUT_OF_RANGE: 'out-of-range' } as const;
export type InsertFailure = (typeof INSERT_FAILURE)[keyof typeof INSERT_FAILURE];

export type InsertSnippetResult = { ok: true; cursor: number } | { ok: false; reason: InsertFailure };

export function captureRangeGuard(state: EditorState, from: number, to: number): RangeGuard {
  const doc = state.doc;
  return {
    from,
    to,
    expectedText: doc.sliceString(from, to),
    expectedBefore: doc.sliceString(Math.max(0, from - CONTEXT_CHARS), from),
    expectedAfter: doc.sliceString(to, Math.min(doc.length, to + CONTEXT_CHARS)),
  };
}

/** Checks a snippet's range and optional expectations against the current state. */
export function checkInsertion(state: EditorState, insertion: SnippetInsertion): InsertFailure | null {
  const { from, to, expectedText, expectedBefore, expectedAfter } = insertion;
  const length = state.doc.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > length) return INSERT_FAILURE.OUT_OF_RANGE;
  if (expectedText !== undefined && state.doc.sliceString(from, to) !== expectedText) return INSERT_FAILURE.STALE;
  if (expectedBefore !== undefined && !state.doc.sliceString(Math.max(0, from - expectedBefore.length), from).endsWith(expectedBefore)) {
    return INSERT_FAILURE.STALE;
  }
  if (expectedAfter !== undefined && !state.doc.sliceString(to, Math.min(length, to + expectedAfter.length)).startsWith(expectedAfter)) {
    return INSERT_FAILURE.STALE;
  }
  return null;
}

/** True when the frozen range is unchanged in `state`. */
export function rangeGuardHolds(state: EditorState, guard: RangeGuard): boolean {
  return checkInsertion(state, { ...guard, text: '' }) === null;
}

/**
 * Replaces `[from, to)` with `text` in ONE transaction (one undo step),
 * puts the cursor at the end of the inserted text and focuses the editor.
 * Nothing is dispatched when the guard fails.
 */
export function insertSnippet(view: EditorView, insertion: SnippetInsertion): InsertSnippetResult {
  const failure = checkInsertion(view.state, insertion);
  if (failure) return { ok: false, reason: failure };
  const cursor = insertion.from + insertion.text.length;
  view.dispatch({
    changes: { from: insertion.from, to: insertion.to, insert: insertion.text },
    selection: EditorSelection.cursor(cursor),
    scrollIntoView: true,
    userEvent: 'input.insert',
  });
  view.focus();
  return { ok: true, cursor };
}

/**
 * Block-level snippets (table, equation environment) must start and end on
 * their own line: adds a newline before/after when the range shares its line
 * with other text.
 */
export function padBlock(state: EditorState, from: number, to: number, text: string): string {
  const startLine = state.doc.lineAt(from);
  const endLine = state.doc.lineAt(to);
  const before = state.doc.sliceString(startLine.from, from);
  const after = state.doc.sliceString(to, endLine.to);
  return `${/\S/.test(before) ? '\n' : ''}${text}${/\S/.test(after) ? '\n' : ''}`;
}
