/** Symbol palette (UX brief §4): categories and the LaTeX each button inserts. `#0` = selection, `#?` = placeholder. */

export const PALETTE_GROUP = { STRUCTURES: 'structures', MATRICES: 'matrices', GREEK: 'greek', RELATIONS: 'relations', OPERATORS: 'operators' } as const;
export type PaletteGroupId = (typeof PALETTE_GROUP)[keyof typeof PALETTE_GROUP];

/** Ids of structured items that have a translated accessible name. */
export type StructureId =
  | 'fraction'
  | 'squareRoot'
  | 'nthRoot'
  | 'power'
  | 'subscript'
  | 'binomial'
  | 'parentheses'
  | 'matrix2'
  | 'matrix3'
  | 'bracketMatrix'
  | 'determinant'
  | 'cases';

export interface SymbolItem {
  glyph: string;
  /** LaTeX command; doubles as the accessible name. */
  latex: string;
}

export interface StructureItem {
  id: StructureId;
  glyph: string;
  latex: string;
}

const symbols = (entries: readonly (readonly [string, string])[]): SymbolItem[] => entries.map(([glyph, latex]) => ({ glyph, latex }));

export const STRUCTURES: readonly StructureItem[] = [
  { id: 'fraction', glyph: 'a⁄b', latex: '\\frac{#0}{#?}' },
  { id: 'squareRoot', glyph: '√x', latex: '\\sqrt{#0}' },
  { id: 'nthRoot', glyph: 'ⁿ√x', latex: '\\sqrt[#?]{#0}' },
  { id: 'power', glyph: 'xⁿ', latex: '#0^{#?}' },
  { id: 'subscript', glyph: 'xₙ', latex: '#0_{#?}' },
  { id: 'binomial', glyph: '(ⁿₖ)', latex: '\\binom{#0}{#?}' },
  { id: 'parentheses', glyph: '( )', latex: '\\left(#0\\right)' },
];

export const MATRICES: readonly StructureItem[] = [
  { id: 'matrix2', glyph: '(2×2)', latex: '\\begin{pmatrix}#0 & #? \\\\ #? & #?\\end{pmatrix}' },
  { id: 'matrix3', glyph: '(3×3)', latex: '\\begin{pmatrix}#0 & #? & #? \\\\ #? & #? & #? \\\\ #? & #? & #?\\end{pmatrix}' },
  { id: 'bracketMatrix', glyph: '[2×2]', latex: '\\begin{bmatrix}#0 & #? \\\\ #? & #?\\end{bmatrix}' },
  { id: 'determinant', glyph: '|2×2|', latex: '\\begin{vmatrix}#0 & #? \\\\ #? & #?\\end{vmatrix}' },
  { id: 'cases', glyph: '{ cases', latex: '\\begin{cases}#0 & #? \\\\ #? & #?\\end{cases}' },
];

export const GREEK = symbols([
  ['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ε', '\\varepsilon'], ['ζ', '\\zeta'],
  ['η', '\\eta'], ['θ', '\\theta'], ['λ', '\\lambda'], ['μ', '\\mu'], ['ν', '\\nu'], ['ξ', '\\xi'],
  ['π', '\\pi'], ['ρ', '\\rho'], ['σ', '\\sigma'], ['τ', '\\tau'], ['φ', '\\varphi'], ['χ', '\\chi'],
  ['ψ', '\\psi'], ['ω', '\\omega'], ['Γ', '\\Gamma'], ['Δ', '\\Delta'], ['Θ', '\\Theta'], ['Λ', '\\Lambda'],
  ['Ξ', '\\Xi'], ['Π', '\\Pi'], ['Σ', '\\Sigma'], ['Φ', '\\Phi'], ['Ψ', '\\Psi'], ['Ω', '\\Omega'],
]);

export const RELATIONS = symbols([
  ['=', '='], ['≠', '\\neq'], ['<', '<'], ['>', '>'], ['≤', '\\leq'], ['≥', '\\geq'], ['≈', '\\approx'], ['≡', '\\equiv'],
  ['∼', '\\sim'], ['∝', '\\propto'], ['∈', '\\in'], ['∉', '\\notin'], ['⊂', '\\subset'], ['⊆', '\\subseteq'], ['∪', '\\cup'], ['∩', '\\cap'],
  ['→', '\\to'], ['⇒', '\\Rightarrow'], ['⇔', '\\Leftrightarrow'], ['∀', '\\forall'], ['∃', '\\exists'],
]);

export const OPERATORS = symbols([
  ['+', '+'], ['−', '-'], ['±', '\\pm'], ['×', '\\times'], ['÷', '\\div'], ['·', '\\cdot'],
  ['∑', '\\sum_{#?}^{#?}#?'], ['∏', '\\prod_{#?}^{#?}#?'], ['∫', '\\int_{#?}^{#?}#?'], ['∮', '\\oint'],
  ['lim', '\\lim_{#? \\to #?}'], ['∂', '\\partial'], ['∇', '\\nabla'], ['∞', '\\infty'], ['…', '\\ldots'], ['⋯', '\\cdots'],
  ['sin', '\\sin'], ['cos', '\\cos'], ['log', '\\log'], ['ln', '\\ln'], ['exp', '\\exp'],
]);
