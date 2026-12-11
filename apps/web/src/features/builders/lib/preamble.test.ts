import { describe, expect, it } from 'vitest';
import { BOOKTABS_REQUIREMENT, missingPackages, scanPreamble } from './preamble';

const DOC = (preamble: string) => `\\documentclass{article}\n${preamble}\n\\begin{document}\nbody\n\\end{document}\n`;

describe('scanPreamble', () => {
  it('collects packages from \\usepackage with options and comma lists', () => {
    const info = scanPreamble(DOC('\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath, amssymb}\n\\RequirePackage{booktabs}'));
    expect(info.known).toBe(true);
    expect([...info.packages].sort()).toEqual(['amsmath', 'amssymb', 'booktabs', 'inputenc']);
  });

  it('ignores commented-out packages but not escaped percent signs', () => {
    const info = scanPreamble(DOC('% \\usepackage{booktabs}\n\\usepackage{amsmath} % note\n\\newcommand{\\pc}{\\%}\\usepackage{graphicx}'));
    expect(info.packages.has('booktabs')).toBe(false);
    expect(info.packages.has('amsmath')).toBe(true);
    expect(info.packages.has('graphicx')).toBe(true);
  });

  it('ignores packages loaded after \\begin{document}', () => {
    const info = scanPreamble('\\documentclass{article}\n\\begin{document}\n\\usepackage{booktabs}\n\\end{document}');
    expect(info.packages.has('booktabs')).toBe(false);
  });

  it('reports an unknown preamble for files without \\documentclass', () => {
    expect(scanPreamble('\\section{Intro}\ntext').known).toBe(false);
  });
});

describe('missingPackages', () => {
  const amsmath = { package: 'amsmath', satisfiedBy: ['amsmath', 'mathtools'] };

  it('reports requirements the preamble does not satisfy', () => {
    const info = scanPreamble(DOC('\\usepackage{graphicx}'));
    expect(missingPackages([amsmath, BOOKTABS_REQUIREMENT], info).map((m) => m.package)).toEqual(['amsmath', 'booktabs']);
  });

  it('accepts an alternative package (mathtools provides amsmath)', () => {
    expect(missingPackages([amsmath], scanPreamble(DOC('\\usepackage{mathtools}')))).toEqual([]);
  });

  it('does not warn when the preamble is unknown', () => {
    expect(missingPackages([amsmath], scanPreamble('no preamble here'))).toEqual([]);
  });
});
