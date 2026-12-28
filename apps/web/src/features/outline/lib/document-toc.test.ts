import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { buildToc, entryAtLine, floatAtLine, numberWidths, subtreeCounts, tocOf } from './document-toc';

const doc = (source: string) => Text.of(source.split('\n'));

const THESIS = String.raw`\documentclass{article}
\renewcommand{\contentsname}{Índice}
\newcommand{\note}[1]{\textit{#1}}
\begin{document}
\section*{Resumen}
Texto.
\section{Contexto y problema}
\begin{enumerate}
  \item Uno
  \item Dos
\end{enumerate}
\section{Propuesta \emph{tecnológica}}
\subsection{Arquitectura}
\begin{figure}[t]
  \includegraphics{a}
  \caption{Arquitectura del \LaTeX{} space}
\end{figure}
\begin{equation}
  x = 1
\end{equation}
\subsubsection{Detalle}
\begin{table}
  \caption{Criterios}
\end{table}
% \section{Comentada}
\begin{verbatim}
\section{Dentro de verbatim}
\end{verbatim}
\subsection{Almacenamiento}
\end{document}
\section{Después del cuerpo}`;

describe('buildToc', () => {
  const toc = buildToc(doc(THESIS));

  it('lists only headings — no macro definitions, lists, items or equations', () => {
    expect(toc.entries.map((e) => e.title)).toEqual(['Resumen', 'Contexto y problema', 'Propuesta tecnológica', 'Arquitectura', 'Detalle', 'Almacenamiento']);
  });

  it('numbers headings like LaTeX: starred ones get no number and do not advance the counters', () => {
    expect(toc.entries.map((e) => e.number)).toEqual([null, '1', '2', '2.1', '2.1.1', '2.2']);
  });

  it('nests entries by level', () => {
    const [, , propuesta, arquitectura, detalle, almacenamiento] = toc.entries;
    expect(toc.roots).toEqual([0, 1, 2]);
    expect(propuesta!.children).toEqual([3, 5]);
    expect(arquitectura!.children).toEqual([4]);
    expect(detalle!.parent).toBe(3);
    expect(almacenamiento!.depth).toBe(1);
  });

  it('collects figures and tables by plain-text caption, numbered per kind, with their line span', () => {
    expect(toc.floats).toEqual([
      { kind: 'figure', number: 1, caption: 'Arquitectura del LaTeX space', line: 14, endLine: 17, entry: 3 },
      { kind: 'table', number: 1, caption: 'Criterios', line: 22, endLine: 24, entry: 4 },
    ]);
  });

  it('counts what each section holds, own and with its subsections', () => {
    expect(toc.entries[3]!.own).toEqual({ figures: 1, tables: 0, equations: 1 });
    expect(subtreeCounts(toc, toc.entries[2]!)).toEqual({ figures: 1, tables: 1, equations: 1 });
  });

  it('stops at \\end{document}: nothing after the body is an entry', () => {
    expect(toc.endLine).toBe(30);
    expect(entryAtLine(toc, 31)).toBeNull();
  });

  it('finds the entry and the float that contain a line', () => {
    expect(entryAtLine(toc, 2)).toBeNull();
    expect(entryAtLine(toc, 9)!.title).toBe('Contexto y problema');
    expect(entryAtLine(toc, 19)!.title).toBe('Arquitectura');
    expect(floatAtLine(toc, 16)!.caption).toBe('Arquitectura del LaTeX space');
    expect(floatAtLine(toc, 18)).toBeNull();
  });

  it('sizes the number column per depth', () => {
    expect(numberWidths(toc)).toEqual([1.5, 3.5, 5.5]);
  });

  it('ignores floats without a caption', () => {
    expect(buildToc(doc('\\section{A}\n\\begin{figure}\n\\includegraphics{x}\n\\end{figure}')).floats).toEqual([]);
  });

  it('memoises per immutable document', () => {
    const d = doc(THESIS);
    expect(tocOf(d)).toBe(tocOf(d));
  });
});
