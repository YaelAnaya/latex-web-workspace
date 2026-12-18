import { describe, expect, it } from 'vitest';
import { loadsLibraryFile, maskComments, planLibraryLoad } from './load-plan';

const apply = (tex: string) => {
  const plan = planLibraryLoad(tex);
  if (!plan) return null;
  return tex.slice(0, plan.from) + plan.insert + tex.slice(plan.to);
};

describe('loadsLibraryFile (mirrors the server check)', () => {
  it('accepts \\addbibresource and \\bibliography lists, ignoring comments', () => {
    expect(loadsLibraryFile('\\addbibresource{pliego.bib}')).toBe(true);
    expect(loadsLibraryFile('\\addbibresource[label=x]{./pliego.bib}')).toBe(true);
    expect(loadsLibraryFile('\\bibliography{refs, pliego}')).toBe(true);
    expect(loadsLibraryFile('\\bibliography{refs,pliego.bib}')).toBe(true);
    expect(loadsLibraryFile('% \\addbibresource{pliego.bib}\n\\bibliography{refs}')).toBe(false);
    expect(loadsLibraryFile('\\bibliographystyle{pliego}')).toBe(false);
    expect(loadsLibraryFile('50\\% \\addbibresource{pliego.bib}')).toBe(true); // an escaped % is not a comment
  });

  it('blanks comments without moving offsets', () => {
    const tex = 'a % b\n\\% c % d\n';
    const masked = maskComments(tex);
    expect(masked).toHaveLength(tex.length);
    expect(masked).toBe('a    \n\\% c    \n');
  });
});

describe('planLibraryLoad', () => {
  it('adds pliego to an existing \\bibliography list', () => {
    const tex = '\\documentclass{article}\n\\begin{document}\nx\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n';
    const plan = planLibraryLoad(tex)!;
    expect(plan).toMatchObject({ command: 'bibliography', preview: '\\bibliography{refs,pliego}' });
    expect(apply(tex)).toContain('\\bibliography{refs,pliego}\n');
    expect(loadsLibraryFile(apply(tex)!)).toBe(true);
  });

  it('handles an empty list and a trailing comma or blanks', () => {
    expect(apply('\\bibliography{}')).toBe('\\bibliography{pliego}');
    expect(apply('\\bibliography{refs, }')).toBe('\\bibliography{refs,pliego }');
    expect(apply('\\bibliography{ refs }')).toBe('\\bibliography{ refs,pliego }');
  });

  it('with biblatex, adds \\addbibresource after the last one', () => {
    const tex = '\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}\n\\addbibresource{more.bib} % mine\n\\begin{document}\n';
    expect(apply(tex)).toBe('\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}\n\\addbibresource{more.bib} % mine\n\\addbibresource{pliego.bib}\n\\begin{document}\n');
    expect(planLibraryLoad(tex)!.preview).toBe('\\addbibresource{pliego.bib}');
  });

  it('with biblatex but no resource yet, adds it after \\usepackage{biblatex}', () => {
    const tex = '\\documentclass{article}\n\\usepackage{csquotes,biblatex}\n\\begin{document}\n\\end{document}';
    expect(apply(tex)).toBe('\\documentclass{article}\n\\usepackage{csquotes,biblatex}\n\\addbibresource{pliego.bib}\n\\begin{document}\n\\end{document}');
  });

  it('without any bibliography setup, adds a BibTeX bibliography before \\end{document}', () => {
    const tex = '\\documentclass{article}\n\\begin{document}\nHola.\n\\end{document}\n';
    expect(apply(tex)).toBe('\\documentclass{article}\n\\begin{document}\nHola.\n\\bibliographystyle{plain}\n\\bibliography{pliego}\n\\end{document}\n');
    const styled = '\\bibliographystyle{alpha}\n\\begin{document}\nx \\end{document}';
    expect(apply(styled)).toBe('\\bibliographystyle{alpha}\n\\begin{document}\nx \n\\bibliography{pliego}\n\\end{document}');
  });

  it('ignores commented commands and returns null when already loaded or there is no place', () => {
    expect(apply('% \\bibliography{refs}\n\\begin{document}\n\\end{document}')).toBe('% \\bibliography{refs}\n\\begin{document}\n\\bibliographystyle{plain}\n\\bibliography{pliego}\n\\end{document}');
    expect(planLibraryLoad('\\addbibresource{pliego.bib}')).toBeNull();
    expect(planLibraryLoad('\\section{Solo un fragmento}')).toBeNull();
  });
});
