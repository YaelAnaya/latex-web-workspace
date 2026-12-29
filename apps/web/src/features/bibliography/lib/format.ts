/** Display helpers for a bibliography-style entry line: `Authors (year). Title. Venue.` */

export function surname(name: string): string {
  if (name.includes(',')) return name.split(',')[0]!.trim();
  const parts = name.split(/\s+/);
  return parts[parts.length - 1] ?? name;
}

/**
 * Authors as written for one or two people ("Jane Doe & Juan Pérez"), "Surname et al." for more
 * (or when the entry itself says "and others"). `author` is the BibTeX plain text (`A and B and C`).
 */
export function formatAuthors(author: string | null | undefined): string | null {
  if (!author) return null;
  const names = author
    .split(/\s+and\s+/i)
    .map((name) => name.trim())
    .filter(Boolean);
  const others = names.at(-1)?.toLowerCase() === 'others';
  const people = others ? names.slice(0, -1) : names;
  if (people.length === 0) return null;
  if (others || people.length > 2) return `${surname(people[0]!)} et al.`;
  return people.join(' & ');
}

/** The period that closes a sentence ending in `text`, or nothing when it already ends with punctuation. */
export function periodAfter(text: string): string {
  return /[.?!]$/.test(text) ? '' : '.';
}

export function withPeriod(text: string): string {
  return `${text}${periodAfter(text)}`;
}

const LOGOS: Record<string, string> = { LaTeX: 'LaTeX', TeX: 'TeX', BibTeX: 'BibTeX', LaTeXe: 'LaTeX2ε', XeTeX: 'XeTeX', LuaTeX: 'LuaTeX' };

/**
 * Readable text from a BibTeX field: logo macros become words (`{\TeX}book` → "TeXbook"), other
 * control sequences and protective braces disappear, `~` becomes a space.
 */
export function plainText(value: string): string {
  return value
    .replace(/\\(LaTeXe|LaTeX|BibTeX|XeTeX|LuaTeX|TeX)(?![a-z])\s*|\\(LaTeXe|LaTeX|BibTeX|XeTeX|LuaTeX|TeX)/g, (_, a?: string, b?: string) => LOGOS[(a ?? b)!] ?? (a ?? b)!)
    .replace(/\\[a-zA-Z]+\*?\s*/g, '')
    .replace(/\\(.)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
