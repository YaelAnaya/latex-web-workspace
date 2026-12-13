import { describe, expect, it } from 'vitest';
import { countWords } from './word-count';

describe('countWords', () => {
  it('counts prose, not commands, comments or math', () => {
    expect(countWords('\\section{Datos}\nLos datos provienen de $x_t$ sensores. % TODO nota\n')).toBe(6);
  });
  it('skips citation keys and labels but keeps argument text of formatting commands', () => {
    expect(countWords('Como \\citet{vaswani2017} muestra \\textbf{claramente}.\\label{sec:a}')).toBe(3);
  });
  it('skips display math environments', () => {
    expect(countWords('Antes\n\\begin{equation}\n a = b + c\n\\end{equation}\ndespués')).toBe(2);
  });
});
