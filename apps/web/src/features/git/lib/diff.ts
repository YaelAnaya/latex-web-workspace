export const DIFF_LINE = { CONTEXT: 'context', ADD: 'add', DEL: 'del', NO_EOL: 'noeol' } as const;
export type DiffLineType = (typeof DIFF_LINE)[keyof typeof DIFF_LINE];

export interface DiffLine {
  type: DiffLineType;
  /** Content without the leading +/-/space marker (the full text for `noeol`). */
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Text after the closing `@@` (usually the enclosing function/section). */
  section: string;
  lines: DiffLine[];
}

export interface DiffFile {
  /** Null for `/dev/null` (new file) or when unknown. */
  oldPath: string | null;
  newPath: string | null;
  /** `diff --git`, `index`, `new file mode`, `rename from`… lines before the first hunk. */
  headerLines: string[];
  hunks: DiffHunk[];
  binary: boolean;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const GIT_HEADER = /^diff --git a\/(.+) b\/(.+)$/;

function stripPrefix(raw: string, prefix: 'a/' | 'b/'): string | null {
  // Names containing spaces carry a trailing TAB in ---/+++ headers.
  const value = raw.replace(/\t.*$/, '').trim();
  if (value === '/dev/null') return null;
  const unquoted = value.startsWith('"') && value.endsWith('"') && value.length >= 2 ? value.slice(1, -1) : value;
  return unquoted.startsWith(prefix) ? unquoted.slice(2) : unquoted;
}

function newFile(): DiffFile {
  return { oldPath: null, newPath: null, headerLines: [], hunks: [], binary: false };
}

/**
 * Parses the plain-text unified diff returned by `GET P/git/diff` (also
 * multi-file `git diff` output) into files → hunks → numbered lines.
 * Hunk bodies are consumed by the line counts of their `@@` header, so a
 * deleted line such as `-- foo` is never mistaken for a `---` file header.
 */
export function parseUnifiedDiff(text: string): DiffFile[] {
  if (text === '') return [];
  const rows = text.split('\n');
  if (rows[rows.length - 1] === '') rows.pop();

  const files: DiffFile[] = [];
  let file = null as DiffFile | null;
  let hunk = null as DiffHunk | null;
  let oldRemaining = 0;
  let newRemaining = 0;
  let oldNo = 0;
  let newNo = 0;
  /** Set once `---`/`+++` were seen for the current file (a second `---` starts a new one). */
  let sawOldHeader = false;

  const startFile = (): DiffFile => {
    const created = newFile();
    file = created;
    files.push(created);
    hunk = null;
    sawOldHeader = false;
    return created;
  };

  for (const row of rows) {
    if (hunk && file) {
      if (row.startsWith('\\')) {
        hunk.lines.push({ type: DIFF_LINE.NO_EOL, text: row, oldNo: null, newNo: null });
        continue;
      }
      if (oldRemaining > 0 || newRemaining > 0) {
        const marker = row[0];
        if (marker === '+' && newRemaining > 0) {
          hunk.lines.push({ type: DIFF_LINE.ADD, text: row.slice(1), oldNo: null, newNo: newNo++ });
          newRemaining--;
          continue;
        }
        if (marker === '-' && oldRemaining > 0) {
          hunk.lines.push({ type: DIFF_LINE.DEL, text: row.slice(1), oldNo: oldNo++, newNo: null });
          oldRemaining--;
          continue;
        }
        if ((marker === ' ' || row === '') && oldRemaining > 0 && newRemaining > 0) {
          hunk.lines.push({ type: DIFF_LINE.CONTEXT, text: row.slice(1), oldNo: oldNo++, newNo: newNo++ });
          oldRemaining--;
          newRemaining--;
          continue;
        }
        // Malformed counts: fall through and treat the row as structure.
      }
    }

    const gitHeader = GIT_HEADER.exec(row);
    if (gitHeader) {
      const current = startFile();
      current.oldPath = gitHeader[1] ?? null;
      current.newPath = gitHeader[2] ?? null;
      current.headerLines.push(row);
      continue;
    }

    const hunkHeader = HUNK_HEADER.exec(row);
    if (hunkHeader) {
      const current: DiffFile = file ?? startFile();
      const oldStart = Number(hunkHeader[1]);
      const oldLines = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
      const newStart = Number(hunkHeader[3]);
      const newLines = hunkHeader[4] === undefined ? 1 : Number(hunkHeader[4]);
      const next: DiffHunk = { header: row, oldStart, oldLines, newStart, newLines, section: hunkHeader[5] ?? '', lines: [] };
      current.hunks.push(next);
      hunk = next;
      oldRemaining = oldLines;
      newRemaining = newLines;
      oldNo = oldStart;
      newNo = newStart;
      continue;
    }

    if (row.startsWith('--- ')) {
      const current: DiffFile = file && !sawOldHeader && file.hunks.length === 0 ? file : startFile();
      current.oldPath = stripPrefix(row.slice(4), 'a/');
      sawOldHeader = true;
      current.headerLines.push(row);
      continue;
    }
    if (row.startsWith('+++ ') && file) {
      file.newPath = stripPrefix(row.slice(4), 'b/');
      file.headerLines.push(row);
      continue;
    }

    const current: DiffFile = file ?? startFile();
    if (/^Binary files .* differ$/.test(row) || row === 'GIT binary patch') current.binary = true;
    const rename = /^rename (from|to) (.+)$/.exec(row);
    if (rename) {
      if (rename[1] === 'from') current.oldPath = rename[2] ?? null;
      else current.newPath = rename[2] ?? null;
    }
    current.headerLines.push(row);
  }
  return files;
}

export interface DiffStats {
  additions: number;
  deletions: number;
}

export function diffStats(files: readonly DiffFile[]): DiffStats {
  let additions = 0;
  let deletions = 0;
  for (const file of files)
    for (const hunk of file.hunks)
      for (const line of hunk.lines) {
        if (line.type === DIFF_LINE.ADD) additions++;
        else if (line.type === DIFF_LINE.DEL) deletions++;
      }
  return { additions, deletions };
}
