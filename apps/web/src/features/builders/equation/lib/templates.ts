const HOLE = '\\placeholder{}';

export type TemplateId = 'blank' | 'equality' | 'fraction' | 'root' | 'sum' | 'integral' | 'limit' | 'matrix' | 'cases';

/** Starting points of the first step; the holes are MathLive placeholders. */
export const TEMPLATES: readonly { id: TemplateId; latex: string }[] = [
  { id: 'blank', latex: '' },
  { id: 'equality', latex: `${HOLE}=${HOLE}` },
  { id: 'fraction', latex: `\\frac{${HOLE}}{${HOLE}}` },
  { id: 'root', latex: `\\sqrt{${HOLE}}` },
  { id: 'sum', latex: `\\sum_{${HOLE}}^{${HOLE}}${HOLE}` },
  { id: 'integral', latex: `\\int_{${HOLE}}^{${HOLE}}${HOLE}\\,d${HOLE}` },
  { id: 'limit', latex: `\\lim_{${HOLE}\\to${HOLE}}${HOLE}` },
  { id: 'matrix', latex: `\\begin{pmatrix}${HOLE} & ${HOLE}\\\\ ${HOLE} & ${HOLE}\\end{pmatrix}` },
  { id: 'cases', latex: `\\begin{cases}${HOLE} & ${HOLE}\\\\ ${HOLE} & ${HOLE}\\end{cases}` },
];

/** Draws every hole (placeholder, `#0`, `#?`) as an empty box, for static rendering. */
export const drawHoles = (latex: string): string => latex.replace(/\\placeholder(?:\{\})?|#[0?]/g, '\\square ');
