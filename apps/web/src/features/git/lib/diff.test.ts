import { describe, expect, it } from 'vitest';
import { diffStats, parseUnifiedDiff } from './diff';

const MODIFIED = [
  'diff --git a/main.tex b/main.tex',
  'index 1111111..2222222 100644',
  '--- a/main.tex',
  '+++ b/main.tex',
  '@@ -1,4 +1,5 @@ \\section{Intro}',
  ' one',
  '-two',
  '+TWO',
  '+two and a half',
  ' three',
  ' four',
  '@@ -20,3 +21,2 @@',
  ' twenty',
  '-twenty-one',
  ' twenty-two',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('returns no files for empty text', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  it('parses paths, hunks and header lines', () => {
    const [file] = parseUnifiedDiff(MODIFIED);
    expect(file).toBeDefined();
    expect(file!.oldPath).toBe('main.tex');
    expect(file!.newPath).toBe('main.tex');
    expect(file!.binary).toBe(false);
    expect(file!.headerLines[0]).toBe('diff --git a/main.tex b/main.tex');
    expect(file!.hunks).toHaveLength(2);
    expect(file!.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 4, newStart: 1, newLines: 5, section: '\\section{Intro}' });
  });

  it('numbers old and new lines across multiple hunks', () => {
    const [file] = parseUnifiedDiff(MODIFIED);
    const rows = file!.hunks.flatMap((h) => h.lines.map((l) => [l.type, l.oldNo, l.newNo, l.text]));
    expect(rows).toEqual([
      ['context', 1, 1, 'one'],
      ['del', 2, null, 'two'],
      ['add', null, 2, 'TWO'],
      ['add', null, 3, 'two and a half'],
      ['context', 3, 4, 'three'],
      ['context', 4, 5, 'four'],
      ['context', 20, 21, 'twenty'],
      ['del', 21, null, 'twenty-one'],
      ['context', 22, 22, 'twenty-two'],
    ]);
    expect(diffStats([file!])).toEqual({ additions: 2, deletions: 2 });
  });

  it('treats a deleted line starting with "-- " as content, not a file header', () => {
    const text = ['--- a/x.tex', '+++ b/x.tex', '@@ -1,2 +1,1 @@', '--- not a header', ' keep', ''].join('\n');
    const files = parseUnifiedDiff(text);
    expect(files).toHaveLength(1);
    expect(files[0]!.hunks[0]!.lines.map((l) => [l.type, l.text])).toEqual([
      ['del', '-- not a header'],
      ['context', 'keep'],
    ]);
  });

  it('keeps "\\ No newline at end of file" markers unnumbered', () => {
    const text = ['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-old', '\\ No newline at end of file', '+new', '\\ No newline at end of file', ''].join('\n');
    const lines = parseUnifiedDiff(text)[0]!.hunks[0]!.lines;
    expect(lines.map((l) => l.type)).toEqual(['del', 'noeol', 'add', 'noeol']);
    expect(lines[1]).toMatchObject({ oldNo: null, newNo: null, text: '\\ No newline at end of file' });
    expect(lines[2]).toMatchObject({ newNo: 1 });
  });

  it('parses new files (/dev/null) and strips the TAB some names carry', () => {
    const text = ['--- /dev/null', '+++ b/my file.tex\t', '@@ -0,0 +1,2 @@', '+a', '+b', ''].join('\n');
    const [file] = parseUnifiedDiff(text);
    expect(file!.oldPath).toBeNull();
    expect(file!.newPath).toBe('my file.tex');
    expect(file!.hunks[0]!.lines.map((l) => l.newNo)).toEqual([1, 2]);
  });

  it('defaults omitted hunk lengths to 1', () => {
    const text = ['--- a/x', '+++ b/x', '@@ -3 +3 @@', '-a', '+b', ''].join('\n');
    const hunk = parseUnifiedDiff(text)[0]!.hunks[0]!;
    expect(hunk).toMatchObject({ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1 });
    expect(hunk.lines.map((l) => [l.oldNo, l.newNo])).toEqual([
      [3, null],
      [null, 3],
    ]);
  });

  it('marks binary files and splits multi-file diffs', () => {
    const text = [
      'diff --git a/fig.png b/fig.png',
      'index 1..2 100644',
      'Binary files a/fig.png and b/fig.png differ',
      'diff --git a/a.tex b/a.tex',
      '--- a/a.tex',
      '+++ b/a.tex',
      '@@ -1 +1 @@',
      '-x',
      '+y',
      '',
    ].join('\n');
    const files = parseUnifiedDiff(text);
    expect(files).toHaveLength(2);
    expect(files[0]!.binary).toBe(true);
    expect(files[0]!.hunks).toHaveLength(0);
    expect(files[1]!.binary).toBe(false);
    expect(files[1]!.newPath).toBe('a.tex');
  });

  it('keeps CRLF carriage returns in the line text', () => {
    const text = ['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a\r', '+b\r', ''].join('\n');
    expect(parseUnifiedDiff(text)[0]!.hunks[0]!.lines.map((l) => l.text)).toEqual(['a\r', 'b\r']);
  });
});
