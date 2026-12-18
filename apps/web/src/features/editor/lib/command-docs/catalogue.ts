import type { CommandArgDoc, CommandDocEntry, Localized } from './types';

/**
 * Curated, bilingual reference for the LaTeX commands people use most in
 * papers and theses. Keys are command names WITHOUT the backslash.
 */

const t = (es: string, en: string): Localized => ({ es, en });

const req = (nameEs: string, nameEn: string, descEs: string, descEn: string): CommandArgDoc => ({
  name: t(nameEs, nameEn),
  description: t(descEs, descEn),
});

const opt = (nameEs: string, nameEn: string, descEs: string, descEn: string): CommandArgDoc => ({
  name: t(nameEs, nameEn),
  optional: true,
  description: t(descEs, descEn),
});

// ── Shared argument docs ──

const ARG_TEXT = req('texto', 'text', 'Texto al que se aplica el formato.', 'Text the formatting is applied to.');
const ARG_TITLE = req('título', 'title', 'Título que se imprime y que aparece en el índice.', 'Title shown in the text and the table of contents.');
const ARG_SHORT_TITLE = opt(
  'título corto',
  'short title',
  'Versión breve para el índice y los encabezados.',
  'Short version for the table of contents and running heads.',
);
const ARG_KEY = req('clave', 'key', 'Clave definida con \\label.', 'Key defined with \\label.');
const ARG_CITE_KEYS = req(
  'claves',
  'keys',
  'Claves de las entradas, separadas por comas.',
  'Keys of the bibliography entries, separated by commas.',
);
const ARG_CITE_PRE = opt('prefijo', 'prefix', 'Texto antes de la cita, p. ej. «véase».', 'Text before the citation, e.g. "see".');
const ARG_CITE_POST = opt('nota', 'postnote', 'Texto después de la cita, p. ej. la página.', 'Text after the citation, e.g. the page.');
const ARG_LENGTH = req(
  'longitud',
  'length',
  'Longitud con unidad, p. ej. 1cm, 12pt o 2\\baselineskip.',
  'Length with a unit, e.g. 1cm, 12pt or 2\\baselineskip.',
);
const ARG_MATH_EXPR = req('expresión', 'expression', 'Expresión matemática a la que se aplica.', 'Mathematical expression it applies to.');
const ARG_SYMBOL = req('símbolo', 'symbol', 'Símbolo o letra que recibe el acento.', 'Symbol or letter that receives the accent.');
const ARG_RULE_WIDTH = opt('grosor', 'width', 'Grosor de la línea, p. ej. 1pt.', 'Thickness of the rule, e.g. 1pt.');
const ARG_COLOR_MODEL = opt(
  'modelo',
  'model',
  'Modelo de color: rgb, RGB, HTML, gray, cmyk…',
  'Colour model: rgb, RGB, HTML, gray, cmyk…',
);
const ARG_COMMAND_NAME = req(
  'comando',
  'command',
  'Nombre del comando a definir, p. ej. \\R.',
  'Name of the command to define, e.g. \\R.',
);
const ARG_NUM_ARGS = opt('núm. de argumentos', 'number of args', 'Cuántos argumentos toma (de 1 a 9).', 'How many arguments it takes (1 to 9).');
const ARG_DEFAULT_ARG = opt(
  'valor por defecto',
  'default value',
  'Valor por defecto del primer argumento, que pasa a ser opcional.',
  'Default for the first argument, which becomes optional.',
);
const ARG_ENV_NAME = req('nombre', 'name', 'Nombre del entorno.', 'Name of the environment.');
const ARG_FILE = req('archivo', 'file', 'Ruta del archivo; la extensión .tex es opcional.', 'File path; the .tex extension is optional.');

// ── Builders for repetitive families ──

const greek = (name: string, glyph: string, es: string, en: string, details?: Localized): [string, CommandDocEntry] => [
  name,
  {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t(`Letra griega ${es} (${glyph}).`, `Greek letter ${en} (${glyph}).`),
    ...(details ? { details } : {}),
    example: `$x = \\${name}$`,
  },
];

const fontSize = (name: string, es: string, en: string): [string, CommandDocEntry] => [
  name,
  {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t(`Cambia el tamaño de la fuente a ${es}.`, `Changes the font size to ${en}.`),
    details: t(
      'Es una declaración: afecta hasta el final del grupo o entorno actual.',
      'It is a declaration: it applies until the end of the current group or environment.',
    ),
    example: `{\\${name} sample text}`,
  },
];

const mathSymbol = (name: string, glyph: string, es: string, en: string, example?: string): [string, CommandDocEntry] => [
  name,
  {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t(`${es} (${glyph}).`, `${en} (${glyph}).`),
    example: example ?? `$a \\${name} b$`,
  },
];

const mathFunction = (name: string, es: string, en: string, limits = false): [string, CommandDocEntry] => [
  name,
  {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t(`Función ${es}, escrita en fuente romana.`, `${en} function, set in roman type.`),
    ...(limits
      ? {
          details: t(
            'En modo display, el subíndice se coloca debajo del operador.',
            'In display mode, the subscript is placed underneath the operator.',
          ),
        }
      : {}),
    example: limits ? `$\\${name}_{x \\in A} f(x)$` : `$\\${name} x$`,
  },
];

const GREEK: readonly (readonly [string, CommandDocEntry])[] = [
  greek('alpha', 'α', 'alfa minúscula', 'alpha, lowercase'),
  greek('beta', 'β', 'beta minúscula', 'beta, lowercase'),
  greek('gamma', 'γ', 'gamma minúscula', 'gamma, lowercase'),
  greek('delta', 'δ', 'delta minúscula', 'delta, lowercase'),
  greek(
    'epsilon',
    'ϵ',
    'épsilon minúscula',
    'epsilon, lowercase',
    t(
      '\\epsilon (ϵ) y \\varepsilon (ε) son formas distintas; elige una y úsala siempre.',
      '\\epsilon (ϵ) and \\varepsilon (ε) are different shapes; pick one and use it consistently.',
    ),
  ),
  greek('zeta', 'ζ', 'zeta minúscula', 'zeta, lowercase'),
  greek('eta', 'η', 'eta minúscula', 'eta, lowercase'),
  greek('theta', 'θ', 'theta minúscula', 'theta, lowercase'),
  greek('iota', 'ι', 'iota minúscula', 'iota, lowercase'),
  greek('kappa', 'κ', 'kappa minúscula', 'kappa, lowercase'),
  greek('lambda', 'λ', 'lambda minúscula', 'lambda, lowercase'),
  greek('mu', 'μ', 'mu minúscula', 'mu, lowercase'),
  greek('nu', 'ν', 'nu minúscula', 'nu, lowercase'),
  greek('xi', 'ξ', 'xi minúscula', 'xi, lowercase'),
  greek('pi', 'π', 'pi minúscula', 'pi, lowercase'),
  greek('rho', 'ρ', 'rho minúscula', 'rho, lowercase'),
  greek('sigma', 'σ', 'sigma minúscula', 'sigma, lowercase'),
  greek('tau', 'τ', 'tau minúscula', 'tau, lowercase'),
  greek('upsilon', 'υ', 'ípsilon minúscula', 'upsilon, lowercase'),
  greek(
    'phi',
    'ϕ',
    'fi minúscula',
    'phi, lowercase',
    t(
      '\\phi (ϕ) y \\varphi (φ) son formas distintas; elige una y úsala siempre.',
      '\\phi (ϕ) and \\varphi (φ) are different shapes; pick one and use it consistently.',
    ),
  ),
  greek('chi', 'χ', 'ji minúscula', 'chi, lowercase'),
  greek('psi', 'ψ', 'psi minúscula', 'psi, lowercase'),
  greek('omega', 'ω', 'omega minúscula', 'omega, lowercase'),
  greek('varepsilon', 'ε', 'épsilon minúscula (variante)', 'epsilon, lowercase variant'),
  greek('vartheta', 'ϑ', 'theta minúscula (variante)', 'theta, lowercase variant'),
  greek('varpi', 'ϖ', 'pi minúscula (variante)', 'pi, lowercase variant'),
  greek('varrho', 'ϱ', 'rho minúscula (variante)', 'rho, lowercase variant'),
  greek('varsigma', 'ς', 'sigma final minúscula', 'final sigma, lowercase'),
  greek('varphi', 'φ', 'fi minúscula (variante)', 'phi, lowercase variant'),
  greek('Gamma', 'Γ', 'gamma mayúscula', 'gamma, uppercase'),
  greek('Delta', 'Δ', 'delta mayúscula', 'delta, uppercase'),
  greek('Theta', 'Θ', 'theta mayúscula', 'theta, uppercase'),
  greek('Lambda', 'Λ', 'lambda mayúscula', 'lambda, uppercase'),
  greek('Xi', 'Ξ', 'xi mayúscula', 'xi, uppercase'),
  greek('Pi', 'Π', 'pi mayúscula', 'pi, uppercase'),
  greek('Sigma', 'Σ', 'sigma mayúscula', 'sigma, uppercase'),
  greek('Upsilon', 'Υ', 'ípsilon mayúscula', 'upsilon, uppercase'),
  greek('Phi', 'Φ', 'fi mayúscula', 'phi, uppercase'),
  greek('Psi', 'Ψ', 'psi mayúscula', 'psi, uppercase'),
  greek('Omega', 'Ω', 'omega mayúscula', 'omega, uppercase'),
];

const FONT_SIZES: readonly (readonly [string, CommandDocEntry])[] = [
  fontSize('tiny', '«tiny», el más pequeño', '"tiny", the smallest'),
  fontSize('scriptsize', '«scriptsize», muy pequeño', '"scriptsize", very small'),
  fontSize('footnotesize', '«footnotesize», el de las notas al pie', '"footnotesize", the footnote size'),
  fontSize('small', '«small», algo menor que el normal', '"small", slightly below normal'),
  fontSize('normalsize', '«normalsize», el tamaño base del documento', '"normalsize", the base size of the document'),
  fontSize('large', '«large», algo mayor que el normal', '"large", slightly above normal'),
  fontSize('Large', '«Large», mayor que \\large', '"Large", bigger than \\large'),
  fontSize('LARGE', '«LARGE», mayor que \\Large', '"LARGE", bigger than \\Large'),
  fontSize('huge', '«huge», muy grande', '"huge", very large'),
  fontSize('Huge', '«Huge», el más grande', '"Huge", the largest'),
];

const MATH_SYMBOLS: readonly (readonly [string, CommandDocEntry])[] = [
  mathSymbol('approx', '≈', 'Relación «aproximadamente igual a»', 'Relation "approximately equal to"'),
  mathSymbol('cap', '∩', 'Operador de intersección de conjuntos', 'Set intersection operator'),
  mathSymbol('cup', '∪', 'Operador de unión de conjuntos', 'Set union operator'),
  mathSymbol('div', '÷', 'Operador de división', 'Division operator'),
  mathSymbol('equiv', '≡', 'Relación de equivalencia o congruencia', 'Equivalence or congruence relation'),
  mathSymbol('exists', '∃', 'Cuantificador existencial «existe»', 'Existential quantifier "there exists"', String.raw`$\exists x \in A$`),
  mathSymbol('forall', '∀', 'Cuantificador universal «para todo»', 'Universal quantifier "for all"', String.raw`$\forall x \in A$`),
  mathSymbol('geq', '≥', 'Relación «mayor o igual que»', 'Relation "greater than or equal to"'),
  mathSymbol('in', '∈', 'Relación de pertenencia a un conjunto', 'Set membership relation', String.raw`$x \in A$`),
  mathSymbol('infty', '∞', 'Símbolo de infinito', 'Infinity symbol', String.raw`$\lim_{n \to \infty} a_n$`),
  mathSymbol('leq', '≤', 'Relación «menor o igual que»', 'Relation "less than or equal to"'),
  mathSymbol('neq', '≠', 'Relación de desigualdad «distinto de»', 'Inequality relation "not equal to"'),
  mathSymbol('notin', '∉', 'Relación de no pertenencia a un conjunto', 'Relation "not an element of"', String.raw`$x \notin A$`),
  mathSymbol('partial', '∂', 'Símbolo de derivada parcial', 'Partial derivative symbol', String.raw`$\frac{\partial f}{\partial x}$`),
  mathSymbol('pm', '±', 'Operador «más o menos»', '"Plus or minus" operator', String.raw`$x = a \pm b$`),
  mathSymbol('propto', '∝', 'Relación de proporcionalidad', 'Proportionality relation'),
  mathSymbol('sim', '∼', 'Relación de similitud o «distribuido como»', 'Similarity relation or "distributed as"', String.raw`$X \sim \mathcal{N}(0, 1)$`),
  mathSymbol('subset', '⊂', 'Relación de subconjunto', 'Subset relation'),
  mathSymbol('subseteq', '⊆', 'Relación de subconjunto o igual', 'Subset-or-equal relation'),
  mathSymbol('times', '×', 'Operador de multiplicación o producto cartesiano', 'Multiplication or Cartesian product operator'),
];

const MATH_ARROWS: readonly (readonly [string, CommandDocEntry])[] = [
  mathSymbol('leftarrow', '←', 'Flecha hacia la izquierda', 'Left arrow'),
  mathSymbol('Leftrightarrow', '⇔', 'Doble flecha en ambos sentidos («si y solo si»)', 'Double two-way arrow ("if and only if")'),
  mathSymbol('mapsto', '↦', 'Flecha «se asigna a», para definir funciones', '"Maps to" arrow, used to define functions', String.raw`$x \mapsto x^2$`),
  mathSymbol('Rightarrow', '⇒', 'Doble flecha de implicación', 'Double arrow for implication'),
  mathSymbol('rightarrow', '→', 'Flecha hacia la derecha', 'Right arrow'),
  mathSymbol('to', '→', 'Flecha hacia la derecha (alias de \\rightarrow)', 'Right arrow (alias of \\rightarrow)', String.raw`$f \colon A \to B$`),
];

const MATH_FUNCTIONS: readonly (readonly [string, CommandDocEntry])[] = [
  mathFunction('arg', 'argumento (arg)', 'Argument (arg)', true),
  mathFunction('cos', 'coseno', 'Cosine'),
  mathFunction('det', 'determinante', 'Determinant', true),
  mathFunction('exp', 'exponencial', 'Exponential'),
  mathFunction('ln', 'logaritmo natural', 'Natural logarithm'),
  mathFunction('log', 'logaritmo', 'Logarithm'),
  mathFunction('max', 'máximo', 'Maximum', true),
  mathFunction('min', 'mínimo', 'Minimum', true),
  mathFunction('sin', 'seno', 'Sine'),
  mathFunction('tan', 'tangente', 'Tangent'),
];

// ── Catalogue ──

const STRUCTURE: Record<string, CommandDocEntry> = {
  // ── Document structure ──
  appendix: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t(
      'Las secciones o capítulos siguientes pasan a numerarse con letras (A, B…).',
      'Following sections or chapters are numbered with letters (A, B…).',
    ),
    details: t(
      'Escríbelo una sola vez, donde empiezan los apéndices.',
      'Write it once, at the point where the appendices begin.',
    ),
    example: String.raw`\appendix
\section{Proofs}`,
  },
  author: {
    package: 'latex',
    mode: 'preamble',
    args: [req('autores', 'authors', 'Nombres de los autores.', 'Names of the authors.')],
    summary: t('Define el autor o autores que imprimirá \\maketitle.', 'Sets the author or authors that \\maketitle will print.'),
    details: t(
      'Separa varios autores con \\and; usa \\thanks para afiliaciones.',
      'Separate several authors with \\and; use \\thanks for affiliations.',
    ),
    example: String.raw`\author{Ana Pérez \and Luis Gómez}`,
  },
  begin: {
    package: 'latex',
    mode: 'any',
    args: [req('entorno', 'environment', 'Nombre del entorno, p. ej. itemize o figure.', 'Environment name, e.g. itemize or figure.')],
    summary: t('Abre un entorno; se cierra con \\end del mismo nombre.', 'Opens an environment; it is closed with \\end of the same name.'),
    details: t(
      'Algunos entornos piden más argumentos tras el nombre, p. ej. \\begin{tabular}{lcr}.',
      'Some environments take more arguments after the name, e.g. \\begin{tabular}{lcr}.',
    ),
    example: String.raw`\begin{itemize}
  \item First point
\end{itemize}`,
  },
  chapter: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia un capítulo numerado y lo añade al índice.', 'Starts a numbered chapter and adds it to the table of contents.'),
    details: t(
      'Solo existe en las clases book y report; en article usa \\section.',
      'Only available in the book and report classes; in article use \\section.',
    ),
    starred: t('Crea el capítulo sin número y sin entrada en el índice.', 'Creates the chapter without a number or a table-of-contents entry.'),
    example: String.raw`\chapter{Introduction}`,
  },
  date: {
    package: 'latex',
    mode: 'preamble',
    args: [req('fecha', 'date', 'Fecha a imprimir; vacío para omitirla.', 'Date to print; leave empty to omit it.')],
    summary: t('Define la fecha del título; \\date{} la deja vacía.', 'Sets the date of the title block; \\date{} leaves it empty.'),
    details: t('Si no usas \\date, se imprime la fecha de compilación (\\today).', 'Without \\date, the compilation date (\\today) is printed.'),
    example: String.raw`\date{March 2025}`,
  },
  end: {
    package: 'latex',
    mode: 'any',
    args: [req('entorno', 'environment', 'Nombre del entorno que se cierra.', 'Name of the environment being closed.')],
    summary: t('Cierra el entorno abierto con \\begin del mismo nombre.', 'Closes the environment opened with \\begin of the same name.'),
    example: String.raw`\begin{center}
  Centered text
\end{center}`,
  },
  item: {
    package: 'latex',
    mode: 'text',
    args: [opt('etiqueta', 'label', 'Marcador que sustituye al símbolo o número.', 'Marker that replaces the bullet or number.')],
    summary: t(
      'Inicia un elemento en un entorno de lista (itemize, enumerate, description).',
      'Starts an item in a list environment (itemize, enumerate, description).',
    ),
    details: t(
      'En description, la etiqueta opcional es el término que se define.',
      'In description, the optional label is the term being defined.',
    ),
    example: String.raw`\item[Note] Remember to cite.`,
  },
  listoffigures: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Imprime la lista de figuras con sus leyendas y páginas.', 'Prints the list of figures with their captions and pages.'),
    details: t('Compila dos veces para que la lista se actualice.', 'Compile twice so the list is up to date.'),
    example: String.raw`\listoffigures`,
  },
  listoftables: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Imprime la lista de tablas con sus leyendas y páginas.', 'Prints the list of tables with their captions and pages.'),
    details: t('Compila dos veces para que la lista se actualice.', 'Compile twice so the list is up to date.'),
    example: String.raw`\listoftables`,
  },
  maketitle: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t(
      'Imprime el título con el autor y la fecha definidos antes.',
      'Prints the title block using the title, author and date set earlier.',
    ),
    details: t(
      'Va después de \\begin{document}; \\title, \\author y \\date deben estar definidos antes.',
      'It goes after \\begin{document}; \\title, \\author and \\date must be defined before it.',
    ),
    example: String.raw`\maketitle`,
  },
  paragraph: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia un párrafo con título en línea, sin numerar por defecto.', 'Starts a paragraph with a run-in heading, unnumbered by default.'),
    starred: t('Crea el título sin número y sin entrada en el índice.', 'Creates the heading without a number or a table-of-contents entry.'),
    example: String.raw`\paragraph{Remark} The result still holds.`,
  },
  part: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia una parte numerada que agrupa varios capítulos o secciones.', 'Starts a numbered part that groups several chapters or sections.'),
    starred: t('Crea la parte sin número y sin entrada en el índice.', 'Creates the part without a number or a table-of-contents entry.'),
    example: String.raw`\part{Foundations}`,
  },
  section: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia una sección numerada y la añade al índice.', 'Starts a numbered section and adds it to the table of contents.'),
    details: t(
      'Coloca \\label justo después del título para poder referenciarla.',
      'Put \\label right after the title so you can reference the section.',
    ),
    starred: t('Crea la sección sin número y sin entrada en el índice.', 'Creates the section without a number or a table-of-contents entry.'),
    example: String.raw`\section{Related work}\label{sec:related}`,
  },
  subparagraph: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia un subpárrafo con título en línea y sangría, sin numerar.', 'Starts an indented sub-paragraph with a run-in heading, unnumbered.'),
    starred: t('Crea el título sin número y sin entrada en el índice.', 'Creates the heading without a number or a table-of-contents entry.'),
    example: String.raw`\subparagraph{Detail} Further explanation.`,
  },
  subsection: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia una subsección numerada dentro de la sección actual.', 'Starts a numbered subsection inside the current section.'),
    starred: t('Crea la subsección sin número y sin entrada en el índice.', 'Creates the subsection without a number or a table-of-contents entry.'),
    example: String.raw`\subsection{Datasets}`,
  },
  subsubsection: {
    package: 'latex',
    mode: 'text',
    args: [ARG_SHORT_TITLE, ARG_TITLE],
    summary: t('Inicia una subsubsección numerada dentro de la subsección actual.', 'Starts a numbered subsubsection inside the current subsection.'),
    starred: t('Crea el título sin número y sin entrada en el índice.', 'Creates the heading without a number or a table-of-contents entry.'),
    example: String.raw`\subsubsection{Preprocessing}`,
  },
  tableofcontents: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Imprime el índice general con los títulos del documento.', 'Prints the table of contents with the document headings.'),
    details: t('Compila dos veces para que el índice se actualice.', 'Compile twice so the table of contents is up to date.'),
    example: String.raw`\tableofcontents`,
  },
  thanks: {
    package: 'latex',
    mode: 'any',
    args: [req('nota', 'note', 'Texto de la nota, p. ej. una afiliación.', 'Text of the note, e.g. an affiliation.')],
    summary: t('Añade una nota al pie asociada al título o a un autor.', 'Adds a footnote attached to the title or to an author.'),
    details: t('Se escribe dentro de \\title o \\author; la nota usa un símbolo en lugar de número.', 'It is written inside \\title or \\author; the note uses a symbol instead of a number.'),
    example: String.raw`\author{Ana Pérez\thanks{Universidad Ejemplo}}`,
  },
  title: {
    package: 'latex',
    mode: 'preamble',
    args: [req('título', 'title', 'Título del documento.', 'Title of the document.')],
    summary: t('Define el título que imprimirá \\maketitle.', 'Sets the title that \\maketitle will print.'),
    details: t('Usa \\\\ para dividir un título largo en varias líneas.', 'Use \\\\ to split a long title over several lines.'),
    example: String.raw`\title{A Study of Graphs}`,
  },
};

const TEXT: Record<string, CommandDocEntry> = {
  // ── Text formatting ──
  bfseries: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Cambia a negrita desde ese punto hasta el final del grupo.', 'Switches to bold face from here to the end of the group.'),
    details: t('Para un fragmento corto, \\textbf es más cómodo; esta forma sirve en bloques.', 'For a short fragment \\textbf is handier; this form suits whole blocks.'),
    example: String.raw`{\bfseries Important: read first.}`,
  },
  centering: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Centra el contenido del grupo o entorno actual.', 'Centers the content of the current group or environment.'),
    details: t(
      'Dentro de figure o table úsalo en vez del entorno center, que añade espacio extra.',
      'Inside figure or table use it instead of the center environment, which adds extra space.',
    ),
    example: String.raw`\centering Centered text`,
  },
  emph: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Enfatiza el texto; normalmente lo pone en cursiva.', 'Emphasizes the text; usually it sets it in italics.'),
    details: t(
      'Dentro de texto ya enfatizado, vuelve a letra recta para que el énfasis se note.',
      'Inside text that is already emphasized it switches back to upright so the emphasis shows.',
    ),
    example: String.raw`This is \emph{really} important.`,
  },
  footnote: {
    package: 'latex',
    mode: 'text',
    args: [opt('número', 'number', 'Número de nota que se fuerza.', 'Note number to force.'), req('texto', 'text', 'Contenido de la nota al pie.', 'Content of the footnote.')],
    summary: t('Añade una nota al pie numerada en la parte inferior de la página.', 'Adds a numbered footnote at the bottom of the page.'),
    details: t(
      'No funciona dentro de tabular ni de flotantes: usa \\footnotemark y \\footnotetext.',
      'It does not work inside tabular or floats: use \\footnotemark and \\footnotetext.',
    ),
    example: String.raw`Some claim.\footnote{See the appendix.}`,
  },
  footnotemark: {
    package: 'latex',
    mode: 'text',
    args: [opt('número', 'number', 'Número de nota que se fuerza.', 'Note number to force.')],
    summary: t('Coloca solo la marca de una nota al pie; el texto va en \\footnotetext.', 'Places only the footnote mark; the text goes in \\footnotetext.'),
    example: String.raw`Value\footnotemark`,
  },
  footnotetext: {
    package: 'latex',
    mode: 'text',
    args: [opt('número', 'number', 'Número de la nota a la que pertenece.', 'Number of the note it belongs to.'), req('texto', 'text', 'Contenido de la nota al pie.', 'Content of the footnote.')],
    summary: t('Define el texto de una nota cuya marca se puso con \\footnotemark.', 'Defines the text of a note whose mark was placed with \\footnotemark.'),
    example: String.raw`\footnotetext{Measured in 2024.}`,
  },
  href: {
    package: 'hyperref',
    mode: 'text',
    args: [
      req('URL', 'URL', 'Dirección a la que apunta el enlace.', 'Address the link points to.'),
      req('texto', 'text', 'Texto visible del enlace.', 'Visible text of the link.'),
    ],
    summary: t('Crea un enlace clicable con texto propio hacia una URL.', 'Creates a clickable link with custom text pointing to a URL.'),
    example: String.raw`\href{https://example.org}{project page}`,
  },
  itshape: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Cambia a cursiva desde ese punto hasta el final del grupo.', 'Switches to italics from here to the end of the group.'),
    example: String.raw`{\itshape Titles of books.}`,
  },
  textbf: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en negrita.', 'Sets the text in bold face.'),
    example: String.raw`This is \textbf{important}.`,
  },
  textcolor: {
    package: 'xcolor',
    mode: 'any',
    args: [
      ARG_COLOR_MODEL,
      req('color', 'color', 'Nombre del color o su valor según el modelo.', 'Colour name or its value in the chosen model.'),
      req('texto', 'text', 'Texto que se colorea.', 'Text to colour.'),
    ],
    summary: t('Escribe el texto en el color indicado.', 'Typesets the text in the given colour.'),
    details: t(
      'Con el modelo HTML el color es hexadecimal: \\textcolor[HTML]{FF0000}{texto}.',
      'With the HTML model the colour is hexadecimal: \\textcolor[HTML]{FF0000}{text}.',
    ),
    example: String.raw`\textcolor{red}{Warning}`,
  },
  textit: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en cursiva.', 'Sets the text in italics.'),
    details: t('Para dar énfasis semántico, usa mejor \\emph.', 'For semantic emphasis, prefer \\emph.'),
    example: String.raw`The journal \textit{Nature}.`,
  },
  textrm: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en la familia romana (con remates).', 'Sets the text in the roman (serif) family.'),
    example: String.raw`\textrm{Serif text}`,
  },
  textsc: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en versalitas.', 'Sets the text in small capitals.'),
    example: String.raw`\textsc{Smith} et al.`,
  },
  textsf: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en la familia sin remates (sans serif).', 'Sets the text in the sans-serif family.'),
    example: String.raw`\textsf{Sans-serif text}`,
  },
  textsl: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en forma inclinada (slanted).', 'Sets the text in a slanted (oblique) shape.'),
    example: String.raw`\textsl{Slanted text}`,
  },
  texttt: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en fuente monoespaciada (máquina de escribir).', 'Sets the text in a monospaced (typewriter) font.'),
    details: t('Los caracteres especiales (_, #, %) deben escaparse con barra invertida.', 'Special characters (_, #, %) must be escaped with a backslash.'),
    example: String.raw`Run \texttt{make build}.`,
  },
  textup: {
    package: 'latex',
    mode: 'text',
    args: [ARG_TEXT],
    summary: t('Pone el texto en forma recta, anulando cursiva o inclinada.', 'Sets the text in upright shape, overriding italic or slanted.'),
    example: String.raw`\textit{Italic \textup{upright} italic}`,
  },
  ttfamily: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Cambia a fuente monoespaciada desde ese punto hasta el final del grupo.', 'Switches to a monospaced font from here to the end of the group.'),
    example: String.raw`{\ttfamily code-like text}`,
  },
  underline: {
    package: 'latex',
    mode: 'any',
    args: [ARG_TEXT],
    summary: t('Subraya el texto.', 'Underlines the text.'),
    details: t(
      'No admite saltos de línea; para texto largo usa los paquetes soul o ulem.',
      'It cannot break across lines; for long text use the soul or ulem packages.',
    ),
    example: String.raw`\underline{key term}`,
  },
  url: {
    package: 'url',
    mode: 'text',
    args: [req('URL', 'URL', 'Dirección que se escribe tal cual.', 'Address typeset verbatim.')],
    summary: t('Escribe una URL en monoespaciado, permitiendo cortarla entre líneas.', 'Typesets a URL in monospace, allowing line breaks inside it.'),
    details: t('Con hyperref, además, la URL se convierte en un enlace clicable.', 'With hyperref the URL also becomes a clickable link.'),
    example: String.raw`\url{https://example.org/docs}`,
  },

  // ── Spacing and line breaks ──
  bigskip: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Inserta un espacio vertical grande entre párrafos.', 'Inserts a large vertical space between paragraphs.'),
    example: String.raw`First part.\bigskip

Second part.`,
  },
  clearpage: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Termina la página e imprime los flotantes pendientes antes de seguir.', 'Ends the page and prints any pending floats before continuing.'),
    details: t(
      'Si las figuras se acumulan al final del documento, un \\clearpage las fuerza a salir.',
      'If figures pile up at the end of the document, a \\clearpage forces them out.',
    ),
    example: String.raw`\clearpage`,
  },
  hfill: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Inserta un espacio horizontal elástico que llena el resto de la línea.', 'Inserts stretchable horizontal space that fills the rest of the line.'),
    example: String.raw`Left \hfill Right`,
  },
  hspace: {
    package: 'latex',
    mode: 'text',
    args: [ARG_LENGTH],
    summary: t('Inserta un espacio horizontal de la longitud indicada.', 'Inserts horizontal space of the given length.'),
    starred: t('Conserva el espacio aunque caiga al inicio o al final de una línea.', 'Keeps the space even at the start or end of a line.'),
    example: String.raw`Left\hspace{1cm}Right`,
  },
  linebreak: {
    package: 'latex',
    mode: 'text',
    args: [opt('prioridad', 'priority', 'De 0 a 4: 0 lo sugiere, 4 lo obliga (por defecto).', 'From 0 to 4: 0 suggests it, 4 forces it (default).')],
    summary: t('Sugiere o fuerza un salto de línea justificando la línea anterior.', 'Suggests or forces a line break, justifying the previous line.'),
    details: t('Estira los espacios para justificar la línea; \\newline no lo hace.', 'It stretches the spaces to justify the line; \\newline does not.'),
    example: String.raw`A long sentence\linebreak[3] continues here.`,
  },
  medskip: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Inserta un espacio vertical mediano entre párrafos.', 'Inserts a medium vertical space between paragraphs.'),
    example: String.raw`First part.\medskip

Second part.`,
  },
  newline: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Termina la línea actual sin iniciar un párrafo nuevo.', 'Ends the current line without starting a new paragraph.'),
    details: t('Para separar párrafos deja una línea en blanco o usa \\par.', 'To separate paragraphs leave a blank line or use \\par.'),
    example: String.raw`First line\newline Second line`,
  },
  newpage: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Termina la página actual y empieza una nueva.', 'Ends the current page and starts a new one.'),
    example: String.raw`\newpage`,
  },
  noindent: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Suprime la sangría de primera línea del párrafo que empieza.', 'Suppresses the first-line indentation of the paragraph that starts.'),
    example: String.raw`\noindent This paragraph has no indentation.`,
  },
  par: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Termina el párrafo actual; equivale a una línea en blanco.', 'Ends the current paragraph; equivalent to a blank line.'),
    example: String.raw`First paragraph.\par Second paragraph.`,
  },
  qquad: {
    package: 'latex',
    mode: 'any',
    args: [],
    summary: t('Inserta un espacio horizontal de 2 em.', 'Inserts a horizontal space of 2 em.'),
    example: String.raw`$a \qquad b$`,
  },
  quad: {
    package: 'latex',
    mode: 'any',
    args: [],
    summary: t('Inserta un espacio horizontal de 1 em.', 'Inserts a horizontal space of 1 em.'),
    example: String.raw`$a \quad b$`,
  },
  raggedleft: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Alinea el texto a la derecha, con el borde izquierdo irregular.', 'Aligns text to the right, leaving the left edge ragged.'),
    example: String.raw`{\raggedleft Right-aligned text.\par}`,
  },
  raggedright: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Alinea el texto a la izquierda, con el borde derecho irregular.', 'Aligns text to the left, leaving the right edge ragged.'),
    details: t(
      'Desactiva la separación silábica; ragged2e ofrece \\RaggedRight, que la conserva.',
      'It disables hyphenation; ragged2e provides \\RaggedRight, which keeps it.',
    ),
    example: String.raw`{\raggedright Left-aligned text.\par}`,
  },
  smallskip: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Inserta un espacio vertical pequeño entre párrafos.', 'Inserts a small vertical space between paragraphs.'),
    details: t('\\smallskip, \\medskip y \\bigskip equivalen a unos 3, 6 y 12 pt elásticos.', '\\smallskip, \\medskip and \\bigskip are about 3, 6 and 12 pt, stretchable.'),
    example: String.raw`First part.\smallskip

Second part.`,
  },
  vfill: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Inserta un espacio vertical elástico que llena el resto de la página.', 'Inserts stretchable vertical space that fills the rest of the page.'),
    example: String.raw`Top of page \vfill Bottom of page`,
  },
  vspace: {
    package: 'latex',
    mode: 'text',
    args: [ARG_LENGTH],
    summary: t('Inserta un espacio vertical de la longitud indicada.', 'Inserts vertical space of the given length.'),
    starred: t('Conserva el espacio aunque caiga al inicio o al final de una página.', 'Keeps the space even at the top or bottom of a page.'),
    example: String.raw`\vspace{1cm}`,
  },

  // ── Special text ──
  LaTeX: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Escribe el logotipo de LaTeX.', 'Typesets the LaTeX logo.'),
    details: t('Añade {} tras él (\\LaTeX{} es) para no perder el espacio siguiente.', 'Add {} after it (\\LaTeX{} is) so the following space is not lost.'),
    example: String.raw`This document uses \LaTeX{}.`,
  },
  ldots: {
    package: 'latex',
    mode: 'any',
    args: [],
    summary: t('Escribe puntos suspensivos con el espaciado tipográfico correcto.', 'Typesets an ellipsis with correct typographic spacing.'),
    details: t('En fórmulas, \\ldots los deja en la línea base y \\cdots los centra.', 'In formulas \\ldots sits on the baseline and \\cdots is centered.'),
    example: String.raw`$x_1, x_2, \ldots, x_n$`,
  },
  TeX: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Escribe el logotipo de TeX.', 'Typesets the TeX logo.'),
    details: t('Añade {} tras él (\\TeX{} es) para no perder el espacio siguiente.', 'Add {} after it (\\TeX{} is) so the following space is not lost.'),
    example: String.raw`Knuth created \TeX{}.`,
  },
  today: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Escribe la fecha en que se compila el documento.', 'Prints the date on which the document is compiled.'),
    example: String.raw`\date{\today}`,
  },

  // ── Font sizes ──
  ...Object.fromEntries(FONT_SIZES),
};

const REFERENCES: Record<string, CommandDocEntry> = {
  // ── References and bibliography ──
  addbibresource: {
    package: 'biblatex',
    mode: 'preamble',
    args: [req('archivo', 'file', 'Nombre del archivo, con extensión .bib.', 'File name, including the .bib extension.')],
    summary: t('Declara el archivo .bib que usará biblatex.', 'Declares the .bib file that biblatex will use.'),
    details: t('Con biblatex se compila con Biber (el backend por defecto), no con BibTeX.', 'With biblatex you compile with Biber (the default backend), not BibTeX.'),
    example: String.raw`\addbibresource{references.bib}`,
  },
  autocite: {
    package: 'biblatex',
    mode: 'text',
    args: [ARG_CITE_PRE, ARG_CITE_POST, ARG_CITE_KEYS],
    summary: t('Cita con la forma que corresponda al estilo de biblatex.', 'Cites in whichever form the biblatex style calls for.'),
    details: t('Su aspecto (paréntesis, superíndice, nota al pie) depende de la opción autocite.', 'Its look (parentheses, superscript, footnote) depends on the autocite option.'),
    example: String.raw`This was shown before.\autocite{smith2020}`,
  },
  autoref: {
    package: 'hyperref',
    mode: 'any',
    args: [ARG_KEY],
    summary: t('Referencia con el tipo incluido (p. ej. «Figura 2») y enlace clicable.', 'References with the type included (e.g. "Figure 2") and a clickable link.'),
    example: String.raw`See \autoref{fig:results}.`,
  },
  bibliography: {
    package: 'latex',
    mode: 'text',
    args: [req('archivos', 'files', 'Archivos .bib sin extensión, separados por comas.', '.bib files without extension, separated by commas.')],
    summary: t('Imprime la bibliografía con BibTeX a partir de uno o más archivos .bib.', 'Prints the BibTeX bibliography from one or more .bib files.'),
    details: t('Va con \\bibliographystyle. Si usas biblatex, emplea \\addbibresource.', 'It goes with \\bibliographystyle. If you use biblatex, use \\addbibresource instead.'),
    example: String.raw`\bibliography{references}`,
  },
  bibliographystyle: {
    package: 'latex',
    mode: 'text',
    args: [req('estilo', 'style', 'Estilo: plain, unsrt, alpha, abbrv, plainnat…', 'Style: plain, unsrt, alpha, abbrv, plainnat…')],
    summary: t('Elige el estilo con el que BibTeX da formato a la bibliografía.', 'Chooses the style BibTeX uses to format the bibliography.'),
    example: String.raw`\bibliographystyle{plain}`,
  },
  cite: {
    package: 'latex',
    mode: 'text',
    args: [opt('nota', 'note', 'Texto tras la cita, p. ej. la página.', 'Text after the citation, e.g. the page.'), ARG_CITE_KEYS],
    summary: t('Cita una o varias referencias de la bibliografía.', 'Cites one or more references from the bibliography.'),
    details: t('Cita varias a la vez con comas: \\cite{a,b}. Con natbib, usa \\citep o \\citet.', 'Cite several at once with commas: \\cite{a,b}. With natbib, use \\citep or \\citet.'),
    example: String.raw`As shown in \cite[p.~5]{knuth1984}.`,
  },
  citeauthor: {
    package: 'natbib',
    mode: 'text',
    args: [ARG_CITE_KEYS],
    summary: t('Escribe solo el nombre del autor de la referencia citada.', 'Prints only the author name of the cited reference.'),
    example: String.raw`\citeauthor{knuth1984} proposed it.`,
  },
  citep: {
    package: 'natbib',
    mode: 'text',
    args: [ARG_CITE_PRE, ARG_CITE_POST, ARG_CITE_KEYS],
    summary: t('Cita entre paréntesis: (Autor, año).', 'Parenthetical citation: (Author, year).'),
    details: t('Con un solo argumento opcional, este es la nota posterior: \\citep[p.~5]{k}.', 'With a single optional argument, it is the postnote: \\citep[p.~5]{k}.'),
    example: String.raw`This is known \citep[see][p.~5]{knuth1984}.`,
  },
  citet: {
    package: 'natbib',
    mode: 'text',
    args: [ARG_CITE_PRE, ARG_CITE_POST, ARG_CITE_KEYS],
    summary: t('Cita en el texto: Autor (año).', 'Textual citation: Author (year).'),
    details: t('Con un solo argumento opcional, este es la nota posterior.', 'With a single optional argument, it is the postnote.'),
    example: String.raw`\citet{knuth1984} introduced literate programming.`,
  },
  citeyear: {
    package: 'natbib',
    mode: 'text',
    args: [ARG_CITE_KEYS],
    summary: t('Escribe solo el año de la referencia citada.', 'Prints only the year of the cited reference.'),
    example: String.raw`Knuth (\citeyear{knuth1984}) argued that…`,
  },
  cref: {
    package: 'cleveref',
    mode: 'any',
    args: [req('claves', 'keys', 'Una o varias claves de \\label, separadas por comas.', 'One or more \\label keys, separated by commas.')],
    summary: t('Referencia añadiendo el tipo automáticamente; admite varias claves.', 'References adding the type automatically; accepts several keys.'),
    details: t('Carga cleveref después de hyperref. \\cref{a,b} agrupa las referencias.', 'Load cleveref after hyperref. \\cref{a,b} groups the references.'),
    example: String.raw`See \cref{fig:a,fig:b}.`,
  },
  Cref: {
    package: 'cleveref',
    mode: 'any',
    args: [req('claves', 'keys', 'Una o varias claves de \\label, separadas por comas.', 'One or more \\label keys, separated by commas.')],
    summary: t('Como \\cref, pero con mayúscula inicial para empezar una frase.', 'Like \\cref, but capitalized for use at the start of a sentence.'),
    example: String.raw`\Cref{sec:method} describes the approach.`,
  },
  eqref: {
    package: 'amsmath',
    mode: 'any',
    args: [req('clave', 'key', 'Clave de la ecuación definida con \\label.', 'Key of the equation defined with \\label.')],
    summary: t('Referencia una ecuación con su número entre paréntesis.', 'References an equation with its number in parentheses.'),
    example: String.raw`By \eqref{eq:energy} we get…`,
  },
  footcite: {
    package: 'biblatex',
    mode: 'text',
    args: [ARG_CITE_PRE, ARG_CITE_POST, ARG_CITE_KEYS],
    summary: t('Pone la cita en una nota al pie.', 'Places the citation in a footnote.'),
    example: String.raw`A classic result.\footcite{knuth1984}`,
  },
  label: {
    package: 'latex',
    mode: 'any',
    args: [req('clave', 'key', 'Clave única, p. ej. fig:results.', 'Unique key, e.g. fig:results.')],
    summary: t('Asigna una clave al elemento actual para poder referenciarlo.', 'Assigns a key to the current element so it can be referenced.'),
    details: t('Va tras \\caption o \\section; usa prefijos (fig:, sec:, eq:) y evita espacios.', 'Put it after \\caption or \\section; use prefixes (fig:, sec:, eq:) and avoid spaces.'),
    example: String.raw`\caption{Results}\label{fig:results}`,
  },
  nameref: {
    package: 'hyperref',
    mode: 'any',
    args: [ARG_KEY],
    summary: t('Inserta el título de la sección o elemento referenciado.', 'Inserts the title of the referenced section or element.'),
    example: String.raw`See the section \nameref{sec:method}.`,
  },
  nocite: {
    package: 'latex',
    mode: 'text',
    args: [ARG_CITE_KEYS],
    summary: t('Incluye entradas en la bibliografía sin citarlas en el texto.', 'Includes entries in the bibliography without citing them in the text.'),
    details: t('\\nocite{*} incluye todas las entradas del archivo .bib.', '\\nocite{*} includes every entry of the .bib file.'),
    example: String.raw`\nocite{*}`,
  },
  pageref: {
    package: 'latex',
    mode: 'any',
    args: [ARG_KEY],
    summary: t('Inserta el número de página del elemento marcado con \\label.', 'Inserts the page number of the element marked with \\label.'),
    example: String.raw`See page~\pageref{fig:results}.`,
  },
  parencite: {
    package: 'biblatex',
    mode: 'text',
    args: [ARG_CITE_PRE, ARG_CITE_POST, ARG_CITE_KEYS],
    summary: t('Cita entre paréntesis según el estilo de biblatex.', 'Parenthetical citation according to the biblatex style.'),
    details: t('Con un solo argumento opcional, este es la nota posterior.', 'With a single optional argument, it is the postnote.'),
    example: String.raw`This is known \parencite[p.~5]{knuth1984}.`,
  },
  printbibliography: {
    package: 'biblatex',
    mode: 'text',
    args: [opt('opciones', 'options', 'Opciones clave=valor, p. ej. title={...}.', 'Key=value options, e.g. title={...}.')],
    summary: t('Imprime en este punto la bibliografía de biblatex.', 'Prints the biblatex bibliography at this point.'),
    example: String.raw`\printbibliography[title={References}]`,
  },
  ref: {
    package: 'latex',
    mode: 'any',
    args: [ARG_KEY],
    summary: t('Inserta el número del elemento marcado con \\label.', 'Inserts the number of the element marked with \\label.'),
    details: t('Escribe Figura~\\ref{…} con ~ para evitar un salto de línea; compila dos veces.', 'Write Figure~\\ref{…} with ~ to avoid a line break; compile twice.'),
    example: String.raw`See Figure~\ref{fig:results}.`,
  },
  textcite: {
    package: 'biblatex',
    mode: 'text',
    args: [ARG_CITE_PRE, ARG_CITE_POST, ARG_CITE_KEYS],
    summary: t('Cita en el texto, con el autor como parte de la frase (biblatex).', 'Textual citation, with the author as part of the sentence (biblatex).'),
    example: String.raw`\textcite{knuth1984} introduced it.`,
  },
};

const FLOATS: Record<string, CommandDocEntry> = {
  // ── Floats, graphics and tables ──
  addlinespace: {
    package: 'booktabs',
    mode: 'text',
    args: [opt('longitud', 'length', 'Espacio vertical; por defecto 0.5em.', 'Vertical space; default is 0.5em.')],
    summary: t('Añade espacio vertical extra entre dos filas de una tabla.', 'Adds extra vertical space between two table rows.'),
    example: String.raw`Row A \\ \addlinespace Row B \\`,
  },
  bottomrule: {
    package: 'booktabs',
    mode: 'text',
    args: [ARG_RULE_WIDTH],
    summary: t('Dibuja la línea gruesa al pie de una tabla.', 'Draws the heavy rule at the bottom of a table.'),
    example: String.raw`\bottomrule`,
  },
  caption: {
    package: 'latex',
    mode: 'text',
    args: [opt('título corto', 'short caption', 'Versión breve para la lista de figuras o tablas.', 'Short version for the list of figures or tables.'), req('texto', 'text', 'Texto de la leyenda.', 'Caption text.')],
    summary: t('Añade una leyenda numerada a una figura o tabla.', 'Adds a numbered caption to a figure or table.'),
    details: t('Va dentro de un flotante; escribe \\label justo después para que apunte al número.', 'It goes inside a float; put \\label right after it so it points to the number.'),
    example: String.raw`\caption{Accuracy by model.}\label{fig:accuracy}`,
  },
  captionof: {
    package: 'caption',
    mode: 'text',
    args: [
      req('tipo', 'type', 'Tipo de flotante: figure o table.', 'Float type: figure or table.'),
      opt('título corto', 'short caption', 'Versión breve para la lista correspondiente.', 'Short version for the matching list.'),
      req('texto', 'text', 'Texto de la leyenda.', 'Caption text.'),
    ],
    summary: t('Pone una leyenda numerada fuera de un flotante.', 'Places a numbered caption outside a float.'),
    details: t('Útil dentro de minipage o de un entorno que no es flotante. capt-of también lo define.', 'Handy inside a minipage or a non-float environment. capt-of also defines it.'),
    example: String.raw`\captionof{figure}{A figure inside a minipage.}`,
  },
  cline: {
    package: 'latex',
    mode: 'text',
    args: [req('columnas', 'columns', 'Rango de columnas, p. ej. 2-3.', 'Column range, e.g. 2-3.')],
    summary: t('Dibuja una línea horizontal solo bajo las columnas indicadas.', 'Draws a horizontal rule only under the given columns.'),
    example: String.raw`\cline{2-3}`,
  },
  graphicspath: {
    package: 'graphicx',
    mode: 'preamble',
    args: [req('rutas', 'paths', 'Carpetas entre llaves, cada una terminada en /.', 'Folders in braces, each ending in /.')],
    summary: t('Indica las carpetas donde buscar imágenes para \\includegraphics.', 'Sets the folders where \\includegraphics looks for images.'),
    details: t('Las llaves van dobles: \\graphicspath{{figures/}{images/}}.', 'The braces are doubled: \\graphicspath{{figures/}{images/}}.'),
    example: String.raw`\graphicspath{{figures/}{images/}}`,
  },
  hline: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Dibuja una línea horizontal entre dos filas de una tabla.', 'Draws a horizontal rule between two table rows.'),
    details: t('Con booktabs es preferible usar \\toprule, \\midrule y \\bottomrule.', 'With booktabs it is better to use \\toprule, \\midrule and \\bottomrule.'),
    example: String.raw`\hline`,
  },
  includegraphics: {
    package: 'graphicx',
    mode: 'text',
    args: [
      opt('opciones', 'options', 'width, height, scale, angle, trim, clip…', 'width, height, scale, angle, trim, clip…'),
      req('archivo', 'file', 'Ruta de la imagen (PDF, PNG, JPG…).', 'Path of the image (PDF, PNG, JPG…).'),
    ],
    summary: t('Inserta una imagen (PDF, PNG, JPG…) en el documento.', 'Inserts an image (PDF, PNG, JPG…) into the document.'),
    details: t('Para ajustarla al ancho del texto usa width=\\linewidth; la extensión es opcional.', 'To fit the text width use width=\\linewidth; the file extension is optional.'),
    example: String.raw`\includegraphics[width=0.8\linewidth]{figures/plot.pdf}`,
  },
  midrule: {
    package: 'booktabs',
    mode: 'text',
    args: [ARG_RULE_WIDTH],
    summary: t('Dibuja la línea intermedia que separa la cabecera del cuerpo de la tabla.', 'Draws the middle rule that separates the table header from its body.'),
    example: String.raw`\midrule`,
  },
  multicolumn: {
    package: 'latex',
    mode: 'text',
    args: [
      req('columnas', 'columns', 'Número de columnas que se unen.', 'Number of columns to merge.'),
      req('alineación', 'alignment', 'Alineación de la celda: l, c, r o |c|.', 'Cell alignment: l, c, r or |c|.'),
      req('texto', 'text', 'Contenido de la celda.', 'Content of the cell.'),
    ],
    summary: t('Une varias columnas de una fila en una sola celda.', 'Merges several columns of a row into a single cell.'),
    details: t('La alineación indicada sustituye a la de la columna original.', 'The alignment given replaces that of the original column.'),
    example: String.raw`\multicolumn{3}{c}{Results}`,
  },
  multirow: {
    package: 'multirow',
    mode: 'text',
    args: [
      req('filas', 'rows', 'Número de filas que se unen.', 'Number of rows to merge.'),
      req('ancho', 'width', 'Ancho de la celda; * usa el ancho natural del texto.', 'Cell width; * uses the natural width of the text.'),
      req('texto', 'text', 'Contenido de la celda.', 'Content of the cell.'),
    ],
    summary: t('Une varias filas de una columna en una sola celda.', 'Merges several rows of a column into a single cell.'),
    example: String.raw`\multirow{2}{*}{Group A}`,
  },
  rowcolor: {
    package: 'colortbl',
    mode: 'text',
    args: [
      ARG_COLOR_MODEL,
      req('color', 'color', 'Color de fondo de la fila.', 'Background colour of the row.'),
    ],
    summary: t('Colorea el fondo de una fila de tabla.', 'Colours the background of a table row.'),
    details: t('Requiere colortbl o xcolor con la opción table; va al inicio de la fila.', 'Requires colortbl or xcolor with the table option; it goes at the start of the row.'),
    example: String.raw`\rowcolor{gray!20} Header & Value \\`,
  },
  tabularnewline: {
    package: 'latex',
    mode: 'text',
    args: [],
    summary: t('Termina una fila de tabla, igual que \\\\ pero sin ambigüedades.', 'Ends a table row, like \\\\ but without ambiguity.'),
    details: t('Úsalo en lugar de \\\\ en columnas con \\raggedright o \\centering.', 'Use it instead of \\\\ in columns that use \\raggedright or \\centering.'),
    example: String.raw`A & B \tabularnewline`,
  },
  toprule: {
    package: 'booktabs',
    mode: 'text',
    args: [ARG_RULE_WIDTH],
    summary: t('Dibuja la línea gruesa en la parte superior de una tabla.', 'Draws the heavy rule at the top of a table.'),
    example: String.raw`\toprule`,
  },
};

const PREAMBLE: Record<string, CommandDocEntry> = {
  // ── Preamble and definitions ──
  addtolength: {
    package: 'latex',
    mode: 'any',
    args: [
      req('longitud', 'length', 'Longitud existente, p. ej. \\textwidth.', 'Existing length, e.g. \\textwidth.'),
      req('valor', 'value', 'Cantidad a sumar; negativa para restar.', 'Amount to add; negative to subtract.'),
    ],
    summary: t('Suma una cantidad a una longitud existente.', 'Adds an amount to an existing length.'),
    example: String.raw`\addtolength{\textwidth}{1cm}`,
  },
  DeclareMathOperator: {
    package: 'amsmath',
    mode: 'preamble',
    args: [
      req('comando', 'command', 'Comando del operador, p. ej. \\Var.', 'Command for the operator, e.g. \\Var.'),
      req('texto', 'text', 'Texto que se imprime, en fuente romana.', 'Text printed, in roman type.'),
    ],
    summary: t('Define un operador matemático con fuente y espaciado como \\sin.', 'Defines a math operator with the font and spacing of \\sin.'),
    starred: t('La versión * coloca los límites encima y debajo en modo display, como \\lim.', 'The * form puts limits above and below in display mode, like \\lim.'),
    example: String.raw`\DeclareMathOperator{\Var}{Var}`,
  },
  documentclass: {
    package: 'latex',
    mode: 'preamble',
    args: [
      opt('opciones', 'options', 'Separadas por comas: 12pt, a4paper, twocolumn…', 'Comma-separated: 12pt, a4paper, twocolumn…'),
      req('clase', 'class', 'Clase del documento: article, report, book…', 'Document class: article, report, book…'),
    ],
    summary: t('Declara la clase del documento (article, report, book…).', 'Declares the document class (article, report, book…).'),
    details: t('Debe ser la primera instrucción del archivo, salvo comentarios.', 'It must be the first instruction in the file, apart from comments.'),
    example: String.raw`\documentclass[12pt,a4paper]{article}`,
  },
  geometry: {
    package: 'geometry',
    mode: 'preamble',
    args: [req('opciones', 'options', 'Pares clave=valor: margin, left, top, a4paper…', 'Key=value pairs: margin, left, top, a4paper…')],
    summary: t('Configura los márgenes y las dimensiones de la página.', 'Configures page margins and dimensions.'),
    details: t('También puede pasarse al cargar el paquete: \\usepackage[margin=2.5cm]{geometry}.', 'It can also be given when loading the package: \\usepackage[margin=2.5cm]{geometry}.'),
    example: String.raw`\geometry{a4paper, margin=2.5cm}`,
  },
  hypersetup: {
    package: 'hyperref',
    mode: 'preamble',
    args: [req('opciones', 'options', 'Pares clave=valor: colorlinks, linkcolor, pdftitle…', 'Key=value pairs: colorlinks, linkcolor, pdftitle…')],
    summary: t('Configura hyperref: colores de enlaces, metadatos del PDF y más.', 'Configures hyperref: link colours, PDF metadata and more.'),
    example: String.raw`\hypersetup{colorlinks=true, linkcolor=blue}`,
  },
  include: {
    package: 'latex',
    mode: 'text',
    args: [ARG_FILE],
    summary: t('Inserta otro archivo .tex empezando en una página nueva (para capítulos).', 'Inserts another .tex file starting on a new page (meant for chapters).'),
    details: t('No puede anidarse; combínalo con \\includeonly para compilar solo ciertos archivos.', 'It cannot be nested; combine it with \\includeonly to compile only some files.'),
    example: String.raw`\include{chapters/introduction}`,
  },
  includeonly: {
    package: 'latex',
    mode: 'preamble',
    args: [req('archivos', 'files', 'Archivos de \\include a compilar, separados por comas.', '\\include files to compile, separated by commas.')],
    summary: t('Limita la compilación a los archivos de \\include indicados.', 'Restricts compilation to the listed \\include files.'),
    details: t('Las referencias de los demás archivos se conservan de la compilación anterior.', 'References from the other files are kept from the previous compilation.'),
    example: String.raw`\includeonly{chapters/methods}`,
  },
  input: {
    package: 'latex',
    mode: 'any',
    args: [ARG_FILE],
    summary: t('Inserta el contenido de otro archivo .tex en este punto.', 'Inserts the contents of another .tex file at this point.'),
    details: t('Puede usarse en cualquier lugar y anidarse, a diferencia de \\include.', 'It can be used anywhere and nested, unlike \\include.'),
    example: String.raw`\input{sections/results}`,
  },
  newcommand: {
    package: 'latex',
    mode: 'preamble',
    args: [ARG_COMMAND_NAME, ARG_NUM_ARGS, ARG_DEFAULT_ARG, req('definición', 'definition', 'Cuerpo del comando; usa #1, #2… para los argumentos.', 'Body of the command; use #1, #2… for the arguments.')],
    summary: t('Define un comando nuevo; da error si ya existe.', 'Defines a new command; raises an error if it already exists.'),
    starred: t('La versión * no admite \\par (párrafos) en los argumentos del comando.', 'The * form does not allow \\par (paragraphs) in the command arguments.'),
    example: String.raw`\newcommand{\R}{\mathbb{R}}`,
  },
  newenvironment: {
    package: 'latex',
    mode: 'preamble',
    args: [
      ARG_ENV_NAME,
      ARG_NUM_ARGS,
      ARG_DEFAULT_ARG,
      req('inicio', 'begin code', 'Código que se ejecuta al abrir el entorno.', 'Code run when the environment opens.'),
      req('fin', 'end code', 'Código que se ejecuta al cerrar el entorno.', 'Code run when the environment closes.'),
    ],
    summary: t('Define un entorno nuevo con su código de apertura y de cierre.', 'Defines a new environment with its opening and closing code.'),
    details: t('Los argumentos (#1…) solo pueden usarse en el código de apertura.', 'The arguments (#1…) can only be used in the opening code.'),
    starred: t('La versión * no admite \\par (párrafos) en los argumentos del entorno.', 'The * form does not allow \\par (paragraphs) in the environment arguments.'),
    example: String.raw`\newenvironment{note}{\begin{quote}\bfseries}{\end{quote}}`,
  },
  newtheorem: {
    package: 'latex',
    mode: 'preamble',
    args: [
      req('nombre', 'name', 'Nombre del entorno, p. ej. theorem.', 'Environment name, e.g. theorem.'),
      req('título', 'title', 'Título impreso, p. ej. Teorema.', 'Printed title, e.g. Theorem.'),
      opt('dentro de', 'within', 'Contador (p. ej. section) que reinicia la numeración.', 'Counter (e.g. section) that resets the numbering.'),
    ],
    summary: t('Define un entorno de tipo teorema con numeración automática.', 'Defines a theorem-like environment with automatic numbering.'),
    details: t('Para compartir contador con otro teorema: \\newtheorem{lemma}[theorem]{Lemma}.', 'To share a counter with another theorem: \\newtheorem{lemma}[theorem]{Lemma}.'),
    starred: t('Con amsthm, \\newtheorem* crea un entorno sin numeración.', 'With amsthm, \\newtheorem* creates an unnumbered environment.'),
    example: String.raw`\newtheorem{theorem}{Theorem}[section]`,
  },
  providecommand: {
    package: 'latex',
    mode: 'preamble',
    args: [ARG_COMMAND_NAME, ARG_NUM_ARGS, ARG_DEFAULT_ARG, req('definición', 'definition', 'Cuerpo del comando; usa #1, #2… para los argumentos.', 'Body of the command; use #1, #2… for the arguments.')],
    summary: t('Define un comando solo si aún no existe; si existe, no hace nada.', 'Defines a command only if it does not exist yet; otherwise does nothing.'),
    starred: t('La versión * no admite \\par (párrafos) en los argumentos del comando.', 'The * form does not allow \\par (paragraphs) in the command arguments.'),
    example: String.raw`\providecommand{\R}{\mathbb{R}}`,
  },
  renewcommand: {
    package: 'latex',
    mode: 'preamble',
    args: [ARG_COMMAND_NAME, ARG_NUM_ARGS, ARG_DEFAULT_ARG, req('definición', 'definition', 'Nuevo cuerpo; usa #1, #2… para los argumentos.', 'New body; use #1, #2… for the arguments.')],
    summary: t('Redefine un comando existente; da error si no existe.', 'Redefines an existing command; raises an error if it does not exist.'),
    starred: t('La versión * no admite \\par (párrafos) en los argumentos del comando.', 'The * form does not allow \\par (paragraphs) in the command arguments.'),
    example: String.raw`\renewcommand{\abstractname}{Summary}`,
  },
  renewenvironment: {
    package: 'latex',
    mode: 'preamble',
    args: [
      ARG_ENV_NAME,
      ARG_NUM_ARGS,
      ARG_DEFAULT_ARG,
      req('inicio', 'begin code', 'Nuevo código al abrir el entorno.', 'New code run when the environment opens.'),
      req('fin', 'end code', 'Nuevo código al cerrar el entorno.', 'New code run when the environment closes.'),
    ],
    summary: t('Redefine un entorno existente; da error si no existe.', 'Redefines an existing environment; raises an error if it does not exist.'),
    starred: t('La versión * no admite \\par (párrafos) en los argumentos del entorno.', 'The * form does not allow \\par (paragraphs) in the environment arguments.'),
    example: String.raw`\renewenvironment{quote}{\begin{itshape}}{\end{itshape}}`,
  },
  setcounter: {
    package: 'latex',
    mode: 'any',
    args: [
      req('contador', 'counter', 'Nombre del contador: page, section, figure…', 'Counter name: page, section, figure…'),
      req('número', 'number', 'Valor entero que se asigna.', 'Integer value to assign.'),
    ],
    summary: t('Asigna un valor a un contador de LaTeX.', 'Assigns a value to a LaTeX counter.'),
    details: t('Con section, el siguiente \\section usará ese valor más uno.', 'With section, the next \\section will use that value plus one.'),
    example: String.raw`\setcounter{page}{1}`,
  },
  setlength: {
    package: 'latex',
    mode: 'any',
    args: [
      req('longitud', 'length', 'Longitud a modificar, p. ej. \\parindent.', 'Length to change, e.g. \\parindent.'),
      req('valor', 'value', 'Nuevo valor con unidad, p. ej. 1.5cm.', 'New value with a unit, e.g. 1.5cm.'),
    ],
    summary: t('Asigna un valor a una longitud, como \\parindent o \\parskip.', 'Assigns a value to a length, such as \\parindent or \\parskip.'),
    example: String.raw`\setlength{\parindent}{0pt}`,
  },
  todo: {
    package: 'todonotes',
    mode: 'text',
    args: [
      opt('opciones', 'options', 'Opciones como inline, color=… o size=….', 'Options such as inline, color=… or size=….'),
      req('nota', 'note', 'Texto de la tarea pendiente.', 'Text of the pending task.'),
    ],
    summary: t('Inserta una nota de pendiente destacada, normalmente en el margen.', 'Inserts a highlighted to-do note, usually in the margin.'),
    details: t('Con la opción inline la nota va en el texto; \\listoftodos reúne todas.', 'With the inline option the note goes in the text; \\listoftodos gathers them all.'),
    example: String.raw`\todo[inline]{Check this number.}`,
  },
  usepackage: {
    package: 'latex',
    mode: 'preamble',
    args: [
      opt('opciones', 'options', 'Opciones del paquete, separadas por comas.', 'Package options, separated by commas.'),
      req('paquetes', 'packages', 'Uno o varios paquetes, separados por comas.', 'One or more packages, separated by commas.'),
    ],
    summary: t('Carga uno o más paquetes que amplían las capacidades de LaTeX.', 'Loads one or more packages that extend what LaTeX can do.'),
    details: t('Las opciones entre corchetes se aplican a todos los paquetes del argumento.', 'Options in brackets apply to every package listed in the argument.'),
    example: String.raw`\usepackage[utf8]{inputenc}`,
  },
};

const MATH: Record<string, CommandDocEntry> = {
  // ── Math: accents, fonts and structure ──
  bar: {
    package: 'latex',
    mode: 'math',
    args: [ARG_SYMBOL],
    summary: t('Pone una barra corta sobre el símbolo (x̄).', 'Puts a short bar over the symbol (x̄).'),
    details: t('Para cubrir varias letras usa \\overline.', 'To cover several letters use \\overline.'),
    example: String.raw`$\bar{x}$`,
  },
  binom: {
    package: 'amsmath',
    mode: 'math',
    args: [
      req('n', 'n', 'Elementos totales (arriba).', 'Total number of elements (top).'),
      req('k', 'k', 'Elementos elegidos (abajo).', 'Number of chosen elements (bottom).'),
    ],
    summary: t('Escribe un coeficiente binomial entre paréntesis.', 'Typesets a binomial coefficient in parentheses.'),
    example: String.raw`$\binom{n}{k}$`,
  },
  ddot: {
    package: 'latex',
    mode: 'math',
    args: [ARG_SYMBOL],
    summary: t('Pone dos puntos sobre el símbolo, p. ej. una segunda derivada.', 'Puts two dots over the symbol, e.g. a second derivative.'),
    example: String.raw`$\ddot{x}$`,
  },
  dfrac: {
    package: 'amsmath',
    mode: 'math',
    args: [
      req('numerador', 'numerator', 'Parte de arriba de la fracción.', 'Top part of the fraction.'),
      req('denominador', 'denominator', 'Parte de abajo de la fracción.', 'Bottom part of the fraction.'),
    ],
    summary: t('Fracción en tamaño de modo display, también dentro de texto en línea.', 'Fraction in display size, even inside inline text.'),
    details: t('En línea aumenta la altura de la línea; úsala con moderación.', 'Inline it increases the line height; use it sparingly.'),
    example: String.raw`$\dfrac{a}{b}$`,
  },
  dot: {
    package: 'latex',
    mode: 'math',
    args: [ARG_SYMBOL],
    summary: t('Pone un punto sobre el símbolo, p. ej. una derivada temporal.', 'Puts a dot over the symbol, e.g. a time derivative.'),
    example: String.raw`$\dot{x}$`,
  },
  frac: {
    package: 'latex',
    mode: 'math',
    args: [
      req('numerador', 'numerator', 'Parte de arriba de la fracción.', 'Top part of the fraction.'),
      req('denominador', 'denominator', 'Parte de abajo de la fracción.', 'Bottom part of the fraction.'),
    ],
    summary: t('Escribe una fracción con su numerador y su denominador.', 'Typesets a fraction with its numerator and denominator.'),
    details: t('En línea sale pequeña; \\dfrac (amsmath) la fuerza a tamaño display.', 'Inline it comes out small; \\dfrac (amsmath) forces display size.'),
    example: String.raw`$\frac{a+b}{2}$`,
  },
  hat: {
    package: 'latex',
    mode: 'math',
    args: [ARG_SYMBOL],
    summary: t('Pone un acento circunflejo sobre el símbolo (x̂).', 'Puts a circumflex accent over the symbol (x̂).'),
    example: String.raw`$\hat{y}$`,
  },
  iint: {
    package: 'amsmath',
    mode: 'math',
    args: [],
    summary: t('Símbolo de integral doble (∬).', 'Double integral symbol (∬).'),
    example: String.raw`$\iint_D f \, dA$`,
  },
  int: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Símbolo de integral (∫); los límites se escriben con _ y ^.', 'Integral symbol (∫); limits are written with _ and ^.'),
    example: String.raw`$\int_0^1 f(x)\,dx$`,
  },
  lim: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Operador de límite; el valor al que tiende se escribe con _.', 'Limit operator; the value it tends to is written with _.'),
    details: t('En modo display, el subíndice se coloca debajo del operador.', 'In display mode, the subscript is placed underneath the operator.'),
    example: String.raw`$\lim_{n \to \infty} a_n$`,
  },
  left: {
    package: 'latex',
    mode: 'math',
    args: [req('delimitador', 'delimiter', 'Delimitador: (, [, \\{, | o . (invisible).', 'Delimiter: (, [, \\{, | or . (invisible).')],
    summary: t('Abre un delimitador que se ajusta a la altura de su contenido.', 'Opens a delimiter that stretches to the height of its content.'),
    details: t('Debe emparejarse con \\right; usa . como delimitador invisible.', 'It must be paired with \\right; use . for an invisible delimiter.'),
    example: String.raw`$\left( \frac{a}{b} \right)$`,
  },
  mathbb: {
    package: 'amssymb',
    mode: 'math',
    args: [req('letras', 'letters', 'Letras mayúsculas, p. ej. R, N o Z.', 'Uppercase letters, e.g. R, N or Z.')],
    summary: t('Escribe letras mayúsculas en doble trazo (ℝ, ℕ, ℤ…).', 'Typesets uppercase letters in blackboard bold (ℝ, ℕ, ℤ…).'),
    details: t('Solo funciona bien con mayúsculas; también lo define amsfonts.', 'It only works well with uppercase letters; amsfonts also defines it.'),
    example: String.raw`$x \in \mathbb{R}$`,
  },
  mathbf: {
    package: 'latex',
    mode: 'math',
    args: [req('símbolos', 'symbols', 'Símbolos que se ponen en negrita.', 'Symbols to set in bold.')],
    summary: t('Pone el argumento en negrita matemática (vectores, matrices).', 'Sets the argument in math bold (vectors, matrices).'),
    details: t('Para letras griegas en negrita usa \\boldsymbol (amsmath).', 'For bold Greek letters use \\boldsymbol (amsmath).'),
    example: String.raw`$\mathbf{v} = (1, 2)$`,
  },
  mathcal: {
    package: 'latex',
    mode: 'math',
    args: [req('letras', 'letters', 'Letras mayúsculas, p. ej. A, L o F.', 'Uppercase letters, e.g. A, L or F.')],
    summary: t('Escribe letras mayúsculas en estilo caligráfico (𝒜, ℒ, ℱ…).', 'Typesets uppercase letters in calligraphic style (𝒜, ℒ, ℱ…).'),
    example: String.raw`$\mathcal{L}(\theta)$`,
  },
  mathit: {
    package: 'latex',
    mode: 'math',
    args: [req('texto', 'text', 'Texto que se pone en cursiva.', 'Text to set in italics.')],
    summary: t('Pone el argumento en cursiva de texto dentro de una fórmula.', 'Sets the argument in text italics inside a formula.'),
    details: t('Útil para nombres de varias letras: \\mathit{diff}; sin él, cada letra es una variable.', 'Useful for multi-letter names: \\mathit{diff}; without it each letter is a variable.'),
    example: String.raw`$x_{\mathit{max}}$`,
  },
  mathrm: {
    package: 'latex',
    mode: 'math',
    args: [req('texto', 'text', 'Texto que se pone en fuente recta.', 'Text to set in upright type.')],
    summary: t('Pone el argumento en fuente romana (recta) dentro de una fórmula.', 'Sets the argument in roman (upright) type inside a formula.'),
    details: t('Úsalo para constantes y unidades (e, d, m); para palabras con espacios usa \\text.', 'Use it for constants and units (e, d, m); for words with spaces use \\text.'),
    example: String.raw`$\mathrm{d}x$`,
  },
  oint: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Símbolo de integral de línea cerrada (∮).', 'Closed line integral symbol (∮).'),
    example: String.raw`$\oint_C \mathbf{F} \cdot d\mathbf{r}$`,
  },
  operatorname: {
    package: 'amsmath',
    mode: 'math',
    args: [req('nombre', 'name', 'Nombre del operador, p. ej. rank.', 'Operator name, e.g. rank.')],
    summary: t('Escribe un nombre de operador en fuente romana con el espaciado correcto.', 'Typesets an operator name in roman type with correct spacing.'),
    details: t('Para un operador que usarás mucho, defínelo con \\DeclareMathOperator.', 'For an operator you will use often, define it with \\DeclareMathOperator.'),
    starred: t('La versión * coloca los límites encima y debajo en modo display.', 'The * form puts limits above and below in display mode.'),
    example: String.raw`$\operatorname{rank}(A)$`,
  },
  overbrace: {
    package: 'latex',
    mode: 'math',
    args: [ARG_MATH_EXPR],
    summary: t('Agrupa la expresión con una llave por encima; admite etiqueta con ^.', 'Groups the expression with a brace above it; a label goes in ^.'),
    example: String.raw`$\overbrace{a+b+c}^{3\text{ terms}}$`,
  },
  overline: {
    package: 'latex',
    mode: 'math',
    args: [ARG_MATH_EXPR],
    summary: t('Dibuja una línea sobre toda la expresión.', 'Draws a line over the whole expression.'),
    example: String.raw`$\overline{AB}$`,
  },
  prod: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Símbolo de productoria (∏); los límites se escriben con _ y ^.', 'Product symbol (∏); limits are written with _ and ^.'),
    example: String.raw`$\prod_{i=1}^{n} x_i$`,
  },
  right: {
    package: 'latex',
    mode: 'math',
    args: [req('delimitador', 'delimiter', 'Delimitador: ), ], \\}, | o . (invisible).', 'Delimiter: ), ], \\}, | or . (invisible).')],
    summary: t('Cierra el delimitador abierto con \\left, ajustado a su contenido.', 'Closes the delimiter opened with \\left, fitted to its content.'),
    example: String.raw`$\left[ \sum_i x_i \right]$`,
  },
  sqrt: {
    package: 'latex',
    mode: 'math',
    args: [
      opt('índice', 'index', 'Índice de la raíz, p. ej. 3 para raíz cúbica.', 'Root index, e.g. 3 for a cube root.'),
      req('radicando', 'radicand', 'Expresión bajo la raíz.', 'Expression under the root.'),
    ],
    summary: t('Escribe una raíz cuadrada, o de otro índice con el argumento opcional.', 'Typesets a square root, or another root with the optional argument.'),
    example: String.raw`$\sqrt[3]{x^2 + 1}$`,
  },
  sum: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Símbolo de sumatoria (∑); los límites se escriben con _ y ^.', 'Summation symbol (∑); limits are written with _ and ^.'),
    example: String.raw`$\sum_{i=1}^{n} i$`,
  },
  text: {
    package: 'amsmath',
    mode: 'math',
    args: [req('texto', 'text', 'Texto normal, con sus espacios.', 'Normal text, spaces included.')],
    summary: t('Escribe texto normal dentro de una fórmula.', 'Typesets normal text inside a formula.'),
    details: t('Respeta los espacios y adopta la fuente del texto que lo rodea.', 'It keeps spaces and follows the font of the surrounding text.'),
    example: String.raw`$x > 0 \text{ for all } n$`,
  },
  tfrac: {
    package: 'amsmath',
    mode: 'math',
    args: [
      req('numerador', 'numerator', 'Parte de arriba de la fracción.', 'Top part of the fraction.'),
      req('denominador', 'denominator', 'Parte de abajo de la fracción.', 'Bottom part of the fraction.'),
    ],
    summary: t('Fracción en tamaño de texto (compacta), incluso en modo display.', 'Fraction in text size (compact), even in display mode.'),
    example: String.raw`$\tfrac{1}{2}$`,
  },
  tilde: {
    package: 'latex',
    mode: 'math',
    args: [ARG_SYMBOL],
    summary: t('Pone una tilde (~) sobre el símbolo.', 'Puts a tilde (~) over the symbol.'),
    example: String.raw`$\tilde{x}$`,
  },
  underbrace: {
    package: 'latex',
    mode: 'math',
    args: [ARG_MATH_EXPR],
    summary: t('Agrupa la expresión con una llave por debajo; admite etiqueta con _.', 'Groups the expression with a brace below it; a label goes in _.'),
    example: String.raw`$\underbrace{a+b+c}_{3\text{ terms}}$`,
  },
  vec: {
    package: 'latex',
    mode: 'math',
    args: [ARG_SYMBOL],
    summary: t('Pone una flecha sobre el símbolo para indicar un vector.', 'Puts an arrow over the symbol to denote a vector.'),
    example: String.raw`$\vec{v}$`,
  },
  widehat: {
    package: 'latex',
    mode: 'math',
    args: [ARG_MATH_EXPR],
    summary: t('Pone un circunflejo ancho que se adapta a la expresión.', 'Puts a wide circumflex that adapts to the expression.'),
    details: t('Abarca varias letras; \\hat es para un solo símbolo.', 'It spans several letters; \\hat is for a single symbol.'),
    example: String.raw`$\widehat{xyz}$`,
  },

  // ── Math: dots and other symbols ──
  cdot: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Punto centrado de multiplicación (·).', 'Centered multiplication dot (·).'),
    example: String.raw`$a \cdot b$`,
  },
  cdots: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Puntos suspensivos centrados en la altura del signo igual (⋯).', 'Ellipsis centered at the height of the equals sign (⋯).'),
    example: String.raw`$1 + 2 + \cdots + n$`,
  },
  ddots: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Puntos suspensivos en diagonal descendente (⋱).', 'Diagonal ellipsis running downwards (⋱).'),
    example: String.raw`$\begin{pmatrix} 1 & & \\ & \ddots & \\ & & 1 \end{pmatrix}$`,
  },
  nabla: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Símbolo nabla, operador de gradiente (∇).', 'Nabla symbol, the gradient operator (∇).'),
    example: String.raw`$\nabla f$`,
  },
  vdots: {
    package: 'latex',
    mode: 'math',
    args: [],
    summary: t('Puntos suspensivos en vertical (⋮).', 'Vertical ellipsis (⋮).'),
    example: String.raw`$\begin{pmatrix} a_1 \\ \vdots \\ a_n \end{pmatrix}$`,
  },

  // ── Math: relations, sets and logic ──
  ...Object.fromEntries(MATH_SYMBOLS),

  // ── Math: arrows ──
  ...Object.fromEntries(MATH_ARROWS),

  // ── Math: operators ──
  ...Object.fromEntries(MATH_FUNCTIONS),

  // ── Math: Greek letters ──
  ...Object.fromEntries(GREEK),
};

export const COMMAND_CATALOGUE: Readonly<Record<string, CommandDocEntry>> = {
  ...STRUCTURE,
  ...TEXT,
  ...REFERENCES,
  ...FLOATS,
  ...PREAMBLE,
  ...MATH,
};
