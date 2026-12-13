/** Which bibliography keys a LaTeX document cites, and how many times. */

/** `\cite`, `\citep*[pre][post]{a,b}`, `\parencite`, `\nocite`, `\Textcite`… (the whole `*cite*` family). */
const CITE_CALL = /\\([A-Za-z]*cite[A-Za-z]*)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^}]*)\}/g;
/** Not citations even though they match the family pattern. */
const NOT_CITATIONS = new Set(['citestyle', 'citeindextrue', 'citeindexfalse']);
const COMMENT = /(^|[^\\])%.*$/gm;

export function scanCitations(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const match of text.replace(COMMENT, '$1').matchAll(CITE_CALL)) {
    if (NOT_CITATIONS.has(match[1]!.toLowerCase())) continue;
    for (const raw of match[2]!.split(',')) {
      const key = raw.trim();
      if (key !== '' && key !== '*') counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function sameCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, n] of a) if (b.get(key) !== n) return false;
  return true;
}
