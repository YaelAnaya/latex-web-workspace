import { describe, expect, it } from 'vitest';
import { loadsPackage, loneMathToken, planUsePackage, problemHelp } from './diagnostic-help';

const ROOT = ['\\documentclass{article}', '\\usepackage[utf8]{inputenc}', '\\usepackage{graphicx}', '% \\usepackage{natbib}', '\\begin{document}', 'Hola \\citep{knuth}.', '\\end{document}', ''].join('\n');

describe('planUsePackage', () => {
  it('adds the package on a new line after the last \\usepackage of the preamble', () => {
    const plan = planUsePackage(ROOT, 'natbib')!;
    const next = ROOT.slice(0, plan.from) + plan.insert + ROOT.slice(plan.from);
    expect(next.split('\n').slice(0, 4)).toEqual(['\\documentclass{article}', '\\usepackage[utf8]{inputenc}', '\\usepackage{graphicx}', '\\usepackage{natbib}']);
  });

  it('falls back to the line after \\documentclass', () => {
    const tex = '\\documentclass{report}\n\\begin{document}\nx\n\\end{document}\n';
    const plan = planUsePackage(tex, 'url')!;
    expect(tex.slice(0, plan.from) + plan.insert + tex.slice(plan.from)).toBe('\\documentclass{report}\n\\usepackage{url}\n\\begin{document}\nx\n\\end{document}\n');
  });

  it('gives no plan when the package is loaded (also in a list) or the file is not a root', () => {
    expect(planUsePackage(ROOT.replace('{graphicx}', '{graphicx,natbib}'), 'natbib')).toBeNull();
    expect(planUsePackage('\\section{Intro}\nTexto.\n', 'natbib')).toBeNull();
    expect(loadsPackage(ROOT, 'natbib')).toBe(false); // the commented line does not count
  });
});

describe('loneMathToken', () => {
  it('finds the one math token outside math', () => {
    expect(loneMathToken('donde x_i representa la ventana $i$-ésima')).toEqual({ from: 6, to: 9, text: 'x_i' });
  });

  it('ignores math, labels, paths and comments; refuses ambiguity', () => {
    expect(loneMathToken('ya en $x_i$ y \\label{fig:a_b} \\includegraphics{img_1} % y_j')).toBeNull();
    expect(loneMathToken('a_1 y b_2 sin dólares')).toBeNull();
  });
});

describe('problemHelp', () => {
  const text = 'Como muestra \\citep{knuth}.';
  const base = { path: 'chapters/intro.tex', text, from: 0, to: 0 };

  it('names the package behind an undefined command and offers to load it in the root', () => {
    const help = problemHelp({ ...base, message: 'Undefined control sequence.', raw: 'l.1 Como muestra \\citep', root: { path: 'main.tex', text: ROOT } });
    expect(help.explanation).toEqual({ code: 'undefinedCommand', params: { command: '\\citep' } });
    expect(help.package).toBe('natbib');
    expect(help.fixes).toEqual([{ kind: 'loadPackage', package: 'natbib', edit: { path: 'main.tex', from: expect.any(Number), to: expect.any(Number), insert: '\n\\usepackage{natbib}' } }]);
  });

  it('offers no package fix without a root, for kernel commands or for biblatex', () => {
    expect(problemHelp({ ...base, message: 'Undefined control sequence.', raw: 'l.1 \\citep' }).fixes).toEqual([]);
    expect(problemHelp({ ...base, message: 'Undefined control sequence.', raw: 'l.1 \\sectoin', root: { path: 'main.tex', text: ROOT } }).package).toBeNull();
    expect(problemHelp({ ...base, message: 'Undefined control sequence.', raw: 'l.1 \\autocite', root: { path: 'main.tex', text: ROOT } }).fixes).toEqual([]);
  });

  it('wraps the lone math token for "Missing $ inserted"', () => {
    const line = 'Sea\ndonde x_i representa\nfin';
    const help = problemHelp({ path: 'a.tex', text: line, from: 4, to: 4, message: 'Missing $ inserted.' });
    expect(help.fixes).toEqual([{ kind: 'wrapMath', text: 'x_i', edit: { path: 'a.tex', from: 10, to: 13, insert: '$x_i$' } }]);
  });

  it('fills the key from the range for TexLab messages', () => {
    const tex = '\\label{sec:intro}';
    expect(problemHelp({ path: 'a.tex', text: tex, from: 7, to: 16, message: 'Unused label' }).explanation).toEqual({ code: 'unusedLabel', params: { key: 'sec:intro' } });
    expect(problemHelp({ path: 'a.tex', text: '\\ref{fig:x}', from: 5, to: 10, message: 'Undefined reference' }).explanation).toEqual({ code: 'undefinedReference', params: { key: 'fig:x' } });
  });

  it('reads TexLab "Undefined reference" by context: a citation key inside \\cite-family arguments, a label otherwise', () => {
    const help = (tex: string, key: string) => {
      const from = tex.indexOf(key);
      return problemHelp({ path: 'a.tex', text: `Texto previo.\n${tex}`, from: from + 14, to: from + 14 + key.length, message: 'Undefined reference' }).explanation;
    };
    expect(help('Como muestra \\citep{knuth1984}.', 'knuth1984')).toEqual({ code: 'undefinedCitation', params: { key: 'knuth1984' } });
    expect(help('\\citep[p.~3]{lamport, knuth1984}', 'knuth1984')).toEqual({ code: 'undefinedCitation', params: { key: 'knuth1984' } });
    expect(help('\\textcite{knuth1984}', 'knuth1984')!.code).toBe('undefinedCitation');
    expect(help('\\nocite{knuth1984}', 'knuth1984')!.code).toBe('undefinedCitation');
    expect(help('Ver \\ref{fig:modelo}.', 'fig:modelo')).toEqual({ code: 'undefinedReference', params: { key: 'fig:modelo' } });
    expect(help('Por \\eqref{eq:1} y \\cref{sec:a}', 'eq:1')!.code).toBe('undefinedReference');
    expect(help('% \\cite{x} comentado \\ref{sec:a}', 'sec:a')!.code).toBe('undefinedReference');
  });

  it('reads TexLab brace errors in a .bib as a .bib syntax error, not a command argument', () => {
    expect(problemHelp({ path: 'refs.bib', text: '@article{a, title = {x}', from: 0, to: 1, message: 'Expecting a curly bracket: "}"' }).explanation?.code).toBe('bibSyntax');
    expect(problemHelp({ path: 'refs.bib', text: '@article{a}}', from: 11, to: 12, message: 'Unexpected "}"' }).explanation?.code).toBe('bibSyntax');
    expect(problemHelp({ path: 'main.tex', text: '\\textbf{x}}', from: 10, to: 11, message: 'Unexpected "}"' }).explanation?.code).toBe('extraBrace');
  });

  it('says nothing about messages it does not know', () => {
    expect(problemHelp({ ...base, message: 'Something unusual happened' })).toEqual({ explanation: null, package: null, fixes: [] });
  });
});
