import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { scanHeadings, sectionPathAt } from './document-structure';

const source = String.raw`\documentclass{article}
\begin{document}
\section{Introducción}
Texto % \section{No es sección}
\section[Corto]{Arquitectura del \emph{sistema}}
\subsection{Objetivos}
\begin{itemize}
  \item Uno
  \begin{enumerate}
    \item Dos
  \end{enumerate}
\end{itemize}
\begin{verbatim}
\section{Tampoco}
\end{verbatim}
\section*{Resultados}
\end{document}`;
const doc = Text.of(source.split('\n'));
const at = (needle: string) => source.indexOf(needle);

describe('document structure', () => {
  it('scans headings, skipping comments and verbatim; plain titles', () => {
    const headings = scanHeadings(doc);
    expect(headings.map((h) => `${h.command}:${h.title}:${h.line}`)).toEqual([
      'section:Introducción:3',
      'section:Arquitectura del sistema:5',
      'subsection:Objetivos:6',
      'section:Resultados:16',
    ]);
  });

  it('section path at a position', () => {
    const headings = scanHeadings(doc);
    expect(sectionPathAt(headings, at('Dos')).map((h) => h.title)).toEqual(['Arquitectura del sistema', 'Objetivos']);
    expect(sectionPathAt(headings, at('Texto')).map((h) => h.title)).toEqual(['Introducción']);
    expect(sectionPathAt(headings, 0)).toEqual([]);
  });

});
