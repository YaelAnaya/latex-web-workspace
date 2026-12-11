/**
 * Line diff for the compare dialog (disk vs buffer / draft). Common prefix and
 * suffix are trimmed, the middle uses an LCS table when it is small enough,
 * otherwise it is shown as a block replacement. Text only (rendered with
 * text nodes).
 */

export const DIFF_OPS = { EQUAL: 'equal', ADD: 'add', DELETE: 'delete' } as const;
export type DiffOp = (typeof DIFF_OPS)[keyof typeof DIFF_OPS];

export interface DiffLine {
  op: DiffOp;
  text: string;
  /** 1-based line numbers on each side (null where absent). */
  oldLine: number | null;
  newLine: number | null;
}

const MAX_CELLS = 4_000_000;

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split('\n');
  const b = newText.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ op: DIFF_OPS.EQUAL, text: a[i]!, oldLine: i + 1, newLine: i + 1 });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n > 0 && m > 0 && n * m <= MAX_CELLS) {
    // LCS lengths from the end: lcs[i][j] for midA[i..], midB[j..].
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * width + j] = midA[i] === midB[j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ op: DIFF_OPS.EQUAL, text: midA[i]!, oldLine: start + i + 1, newLine: start + j + 1 });
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!)) {
        // Deletions first on ties (conventional unified-diff order).
        out.push({ op: DIFF_OPS.DELETE, text: midA[i]!, oldLine: start + i + 1, newLine: null });
        i++;
      } else {
        out.push({ op: DIFF_OPS.ADD, text: midB[j]!, oldLine: null, newLine: start + j + 1 });
        j++;
      }
    }
  } else {
    midA.forEach((text, k) => out.push({ op: DIFF_OPS.DELETE, text, oldLine: start + k + 1, newLine: null }));
    midB.forEach((text, k) => out.push({ op: DIFF_OPS.ADD, text, oldLine: null, newLine: start + k + 1 }));
  }

  for (let k = 0; k < a.length - endA; k++) {
    out.push({ op: DIFF_OPS.EQUAL, text: a[endA + k]!, oldLine: endA + k + 1, newLine: endB + k + 1 });
  }
  return out;
}

/** Collapses long equal runs to `context` lines around changes. */
export function withContext(lines: readonly DiffLine[], context = 3): (DiffLine | { op: 'skip'; count: number })[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.op === DIFF_OPS.EQUAL) return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k++) keep[k] = true;
  });
  const out: (DiffLine | { op: 'skip'; count: number })[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped > 0) out.push({ op: 'skip', count: skipped });
      skipped = 0;
      out.push(line);
    } else skipped++;
  });
  if (skipped > 0) out.push({ op: 'skip', count: skipped });
  return out;
}
