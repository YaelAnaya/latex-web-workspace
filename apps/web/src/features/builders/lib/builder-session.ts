import type { EditorState } from '@codemirror/state';
import { captureRangeGuard, type RangeGuard } from '@/features/editor/lib/insert-snippet';
import { scanPreamble, type PreambleInfo } from './preamble';
import { parseMathExpression, type MathExpression } from '../equation/lib/latex';

export const BUILDER_KIND = { EQUATION: 'equation', TABLE: 'table' } as const;
export type BuilderKind = (typeof BUILDER_KIND)[keyof typeof BUILDER_KIND];

/** Everything a builder dialog freezes when it opens. */
export interface BuilderContext {
  path: string;
  fileName: string;
  guard: RangeGuard;
  preamble: PreambleInfo;
  /** Equation builder only: the selection parsed as a math expression to edit. */
  existing: MathExpression | null;
}

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Freezes the target range from the current selection.
 * - empty selection: insert at the cursor;
 * - selection that is exactly one math expression (equation builder): replace it, preloaded;
 * - any other selection: insert after it, never overwriting the user's text.
 */
export function captureBuilderContext(kind: BuilderKind, path: string, state: EditorState): BuilderContext {
  const { from, to } = state.selection.main;
  const selected = state.doc.sliceString(from, to);
  const existing = kind === BUILDER_KIND.EQUATION && from !== to ? parseMathExpression(selected) : null;
  const guard = existing || from === to ? captureRangeGuard(state, from, to) : captureRangeGuard(state, to, to);
  return { path, fileName: basename(path), guard, preamble: scanPreamble(state.doc.toString()), existing };
}
