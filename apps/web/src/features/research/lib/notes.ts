/**
 * The sections of a review as single notes: one per line, with its page and, in the results, its measure
 * and value. Agents write "measure: value. conditions (p. 3, §2)"; what is written otherwise stays as text.
 */
import type { ResearchFinding } from '@/lib/api-contract';

export const SECTIONS = ['problem', 'method', 'data', 'results', 'limitations'] as const;
export type Section = (typeof SECTIONS)[number];

export interface Note {
  id: string;
  section: Section;
  text: string;
  /** Only when the line reads "measure: value. conditions". */
  measure?: { label: string; value: string; context: string };
  locator: string;
}

export function notesOf(review: ResearchFinding | undefined, section: Section): Note[] {
  return (review?.sections[section] ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const at = /\s*\((p{1,2}\.[^()]*)\)\.?$/.exec(line);
      const text = at ? line.slice(0, at.index) : line;
      const parts = section === 'results' ? /^([^:]{2,80}):\s+(.+)$/.exec(text) : null;
      const end = parts ? parts[2]!.search(/\.\s+/) : -1;
      return {
        id: `${section}-${i}`,
        section,
        text,
        locator: at?.[1] ?? '',
        ...(parts && { measure: { label: parts[1]!, value: (end < 0 ? parts[2]! : parts[2]!.slice(0, end)).replace(/\.$/, ''), context: end < 0 ? '' : parts[2]!.slice(end + 1).trim() } }),
      };
    });
}

/** The pages of a locator, without sections or tables: "p. 99:6, §3.1; p. 99:25, §8" is "99:6, 99:25". */
export const pages = (locator: string) => [...locator.matchAll(/pp?\.\s*([\d:]+(?:-\d+)?)/g)].map((m) => m[1]!);
