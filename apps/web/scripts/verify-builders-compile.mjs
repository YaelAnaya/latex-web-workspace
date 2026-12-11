#!/usr/bin/env node
// Compile check for the visual builders (FR-13 / FR-15, TRD §7 "validate output by compiling fixtures").
//
// Writes a 3x4 special-character table (all three border styles, floating and plain tabular) and
// fraction/matrix equations (inline, display, numbered) — produced by the REAL serializers — into a
// temporary copy of tests/fixtures/projects/thesis/main.tex and compiles it with latexmk.
//
// Run: pnpm --filter @latexws/web verify:builders   (uses tsx to import the TypeScript serializers)
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const fixture = path.join(repoRoot, 'tests/fixtures/projects/thesis');

const { ALIGN, BORDER, OUTPUT, createTable, setAlign, setCell } = await import('../src/features/builders/table/lib/model.ts');
const { serializeTable } = await import('../src/features/builders/table/lib/serialize.ts');
const { EQUATION_MODE, wrapEquation } = await import('../src/features/builders/equation/lib/latex.ts');

function specialTable(border, output) {
  const cells = [
    ['Nombre', 'A & B', '100%', 'Costo $'],
    ['#1', 'a_b', '{x}', 'x^2'],
    ['~', 'C:\\dir', 'ñandú', ''],
  ];
  let model = createTable(3, 4, border);
  cells.forEach((row, r) => row.forEach((text, c) => (model = setCell(model, r, c, { text }))));
  [ALIGN.LEFT, ALIGN.CENTER, ALIGN.RIGHT, ALIGN.RIGHT].forEach((align, c) => (model = setAlign(model, c, align)));
  model = setCell(model, 2, 3, { text: '$\\alpha_1$', raw: true });
  return { ...model, output, caption: 'Datos & resultados (100%)', label: `tab:${border}` };
}

const blocks = [
  '\\section{Verificación de asistentes}',
  ...[BORDER.BOOKTABS, BORDER.ALL, BORDER.NONE].map((border) => serializeTable(specialTable(border, OUTPUT.TABLE))),
  serializeTable(specialTable(BORDER.ALL, OUTPUT.TABULAR)),
  `Inline: ${wrapEquation({ mode: EQUATION_MODE.INLINE, label: '', latex: '\\frac{a}{b}+\\sqrt{x}' })} y referencia a la Tabla~\\ref{tab:booktabs}.`,
  wrapEquation({ mode: EQUATION_MODE.DISPLAY, label: '', latex: '\\begin{pmatrix}1 & 0 \\\\ 0 & 1\\end{pmatrix}' }),
  wrapEquation({ mode: EQUATION_MODE.EQUATION, label: 'eq:builder', latex: '\\frac{\\partial f}{\\partial x} = \\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}\\mathbb{R}' }),
  'Véase la ecuación~\\eqref{eq:builder}.',
];

const work = mkdtempSync(path.join(tmpdir(), 'latexws-builders-'));
let exitCode = 1;
try {
  cpSync(fixture, work, { recursive: true });
  const mainPath = path.join(work, 'main.tex');
  const main = readFileSync(mainPath, 'utf8');
  const marker = '\\section{Conclusiones}';
  if (!main.includes(marker)) throw new Error(`marker ${marker} not found in fixture main.tex`);
  writeFileSync(mainPath, main.replace(marker, `${blocks.join('\n\n')}\n\n${marker}`));

  console.log(`temp project: ${work}`);
  const run = spawnSync('latexmk', ['-norc', '-pdf', '-interaction=nonstopmode', '-halt-on-error', 'main.tex'], { cwd: work, encoding: 'utf8' });
  if (run.error) throw run.error;
  const pdf = path.join(work, 'main.pdf');
  if (run.status === 0 && existsSync(pdf)) {
    const log = readFileSync(path.join(work, 'main.log'), 'utf8');
    const errors = log.split('\n').filter((line) => line.startsWith('!'));
    console.log(`latexmk OK: main.pdf generated (${errors.length} LaTeX errors in log)`);
    exitCode = errors.length === 0 ? 0 : 1;
  } else {
    console.error(run.stdout.split('\n').slice(-40).join('\n'));
    console.error(run.stderr);
    console.error(`latexmk FAILED with status ${run.status}`);
  }
} finally {
  if (process.env.KEEP_TMP === '1') console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(exitCode);
