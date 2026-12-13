/**
 * Prose word count for LaTeX source (status bar): comments, math and command names are skipped,
 * so `\section{Datos}` counts "Datos" but not "section". An estimate, like Word's, not texcount.
 */
export function countWords(source: string): number {
  const text = source
    .replace(/(^|[^\\])%.*$/gm, '$1')
    .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g, ' ')
    .replace(/\\begin\{(equation|align|gather|multline|eqnarray)\*?\}[\s\S]*?\\end\{\1\*?\}/g, ' ')
    .replace(/\\(?:cite[a-z]*|ref|cref|eqref|label|includegraphics|input|include|usepackage|documentclass|begin|end)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?/g, ' ');
  return (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
}
