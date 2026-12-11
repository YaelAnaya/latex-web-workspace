import { describe, expect, it } from 'vitest';
import { CITE_COMMAND, CITE_STYLE, citationOptions, detectCiteStyle, formatCitation, styleFromSources } from './citation';

describe('citation', () => {
  it('detects natbib and biblatex in the preamble only', () => {
    expect(detectCiteStyle('\\documentclass{article}\n\\usepackage[numbers]{natbib}\n\\begin{document}').style).toBe(CITE_STYLE.NATBIB);
    expect(detectCiteStyle('\\documentclass{article}\n\\usepackage[backend=biber]{biblatex}\n\\begin{document}').style).toBe(CITE_STYLE.BIBLATEX);
    expect(detectCiteStyle('\\documentclass{article}\n% \\usepackage{natbib}\n\\begin{document}').style).toBe(CITE_STYLE.NONE);
    expect(detectCiteStyle('\\documentclass{article}\n\\begin{document}\n\\usepackage{natbib}').style).toBe(CITE_STYLE.NONE);
  });

  it('suggests commands per style but keeps all five selectable', () => {
    const natbib = citationOptions(CITE_STYLE.NATBIB);
    expect(natbib.suggested).toEqual([CITE_COMMAND.CITEP, CITE_COMMAND.CITET, CITE_COMMAND.CITE]);
    expect(natbib.ordered).toHaveLength(5);
    expect(new Set(natbib.ordered).size).toBe(5);
    expect(citationOptions(CITE_STYLE.BIBLATEX).ordered[0]).toBe(CITE_COMMAND.AUTOCITE);
    expect(citationOptions(CITE_STYLE.NONE).suggested).toEqual([CITE_COMMAND.CITE]);
  });

  it('uses the first source with a known preamble', () => {
    expect(styleFromSources(['\\section{x}', '\\documentclass{article}\\usepackage{biblatex}'])).toBe(CITE_STYLE.BIBLATEX);
    expect(styleFromSources(['\\section{x}'])).toBe(CITE_STYLE.NONE);
  });

  it('formats the command', () => {
    expect(formatCitation(CITE_COMMAND.CITEP, ['newkey'])).toBe('\\citep{newkey}');
    expect(formatCitation(CITE_COMMAND.CITE, ['a', 'b'])).toBe('\\cite{a,b}');
  });
});
