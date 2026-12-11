/** Citation commands and the preamble-based suggestion (natbib / biblatex), FR-11. */
import { scanPreamble } from '../../builders/lib/preamble';

export const CITE_COMMAND = {
  CITE: 'cite',
  CITEP: 'citep',
  CITET: 'citet',
  PARENCITE: 'parencite',
  AUTOCITE: 'autocite',
} as const;
export type CiteCommand = (typeof CITE_COMMAND)[keyof typeof CITE_COMMAND];

export const CITE_COMMANDS: readonly CiteCommand[] = [
  CITE_COMMAND.CITE,
  CITE_COMMAND.CITEP,
  CITE_COMMAND.CITET,
  CITE_COMMAND.PARENCITE,
  CITE_COMMAND.AUTOCITE,
];

export const CITE_STYLE = { NATBIB: 'natbib', BIBLATEX: 'biblatex', NONE: 'none' } as const;
export type CiteStyle = (typeof CITE_STYLE)[keyof typeof CITE_STYLE];

const SUGGESTED: Record<CiteStyle, readonly CiteCommand[]> = {
  natbib: [CITE_COMMAND.CITEP, CITE_COMMAND.CITET, CITE_COMMAND.CITE],
  biblatex: [CITE_COMMAND.AUTOCITE, CITE_COMMAND.PARENCITE, CITE_COMMAND.CITE],
  none: [CITE_COMMAND.CITE],
};

export interface CitationOptions {
  style: CiteStyle;
  /** Commands the loaded packages support, best first. */
  suggested: readonly CiteCommand[];
  /** Every command, suggested ones first (the rest stay selectable: the preamble may live elsewhere). */
  ordered: readonly CiteCommand[];
}

/** Detects natbib/biblatex in a document's preamble. `known` is false when it has no `\documentclass`. */
export function detectCiteStyle(source: string): { style: CiteStyle; known: boolean } {
  const info = scanPreamble(source);
  if (info.packages.has('biblatex')) return { style: CITE_STYLE.BIBLATEX, known: info.known };
  if (info.packages.has('natbib')) return { style: CITE_STYLE.NATBIB, known: info.known };
  return { style: CITE_STYLE.NONE, known: info.known };
}

export function citationOptions(style: CiteStyle): CitationOptions {
  const suggested = SUGGESTED[style];
  return { style, suggested, ordered: [...suggested, ...CITE_COMMANDS.filter((c) => !suggested.includes(c))] };
}

/** Picks the style from the first source with a known preamble (the active buffer goes first). */
export function styleFromSources(sources: readonly string[]): CiteStyle {
  for (const source of sources) {
    const { style, known } = detectCiteStyle(source);
    if (known) return style;
  }
  return CITE_STYLE.NONE;
}

export function formatCitation(command: CiteCommand, keys: readonly string[]): string {
  return `\\${command}{${keys.join(',')}}`;
}
