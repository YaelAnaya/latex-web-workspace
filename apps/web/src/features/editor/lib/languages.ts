import type { Extension } from '@codemirror/state';
import { bibtexLanguage } from './bibtex-language';
import { latexLanguage } from './latex-language';

export const LANGUAGE_IDS = { LATEX: 'latex', BIBTEX: 'bibtex', PLAIN: 'plaintext' } as const;
export type LanguageId = (typeof LANGUAGE_IDS)[keyof typeof LANGUAGE_IDS];

const LATEX_EXT = /\.(tex|sty|cls|ltx|dtx|ins|bbx|cbx|lbx|tikz)$/i;
const BIB_EXT = /\.bib$/i;

export function languageIdForPath(path: string): LanguageId {
  if (LATEX_EXT.test(path)) return LANGUAGE_IDS.LATEX;
  if (BIB_EXT.test(path)) return LANGUAGE_IDS.BIBTEX;
  return LANGUAGE_IDS.PLAIN;
}

export function languageExtension(id: LanguageId): Extension {
  switch (id) {
    case LANGUAGE_IDS.LATEX:
      return latexLanguage;
    case LANGUAGE_IDS.BIBTEX:
      return bibtexLanguage;
    default:
      return [];
  }
}
