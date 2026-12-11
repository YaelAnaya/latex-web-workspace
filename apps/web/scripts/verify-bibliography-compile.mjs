#!/usr/bin/env node
// Compile check for the bibliography feature (FR-11, TRD §7 "validate output by compiling fixtures").
//
// Takes a temporary copy of tests/fixtures/projects/thesis, appends an article and a book with special
// characters to refs.bib through the REAL serializers (localized insertion: the original bytes must stay
// untouched), cites them from main.tex with the REAL citation formatter (\citep / \citet / \cite) and runs
// latexmk (which runs bibtex). Fails on LaTeX errors, undefined citations or BibTeX errors/warnings.
//
// Run: pnpm --filter @latexws/web verify:bibliography   (uses tsx to import the TypeScript serializers)
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const fixture = path.join(repoRoot, 'tests/fixtures/projects/thesis');

const { ENTRY_TYPE, planEntryInsertion, serializeEntry, validateDraft, hasErrors } = await import('../src/features/bibliography/lib/new-entry.ts');
const { CITE_COMMAND, formatCitation } = await import('../src/features/bibliography/lib/citation.ts');
const { parseBibtex } = await import('../src/features/bibliography/lib/parser.ts');

const text = (value, raw = false) => ({ value, raw });
const drafts = [
  {
    type: ENTRY_TYPE.ARTICLE,
    key: 'newkey',
    fields: {
      author: text('Zoë Núñez and R&D Team'),
      title: text('Costs & benefits: 100% of #1 R_0 $5 {LaTeX} ~ a^b'),
      journal: text('Journal of {Special} Characters'),
      year: text('2024'),
      volume: text('12'),
      pages: text('1--10'),
    },
  },
  {
    type: ENTRY_TYPE.BOOK,
    key: 'book:new-2025',
    fields: {
      author: text('Ada Lovelace'),
      title: text('A path\\to {unbalanced'),
      publisher: text('Springer & Sons'),
      year: text('2025'),
      edition: text('$\\mathrm{2}^{nd}$', true), // raw value: LaTeX markup kept verbatim
    },
  },
];

const work = mkdtempSync(path.join(tmpdir(), 'latexws-bibliography-'));
let exitCode = 1;
try {
  cpSync(fixture, work, { recursive: true });
  const bibPath = path.join(work, 'refs.bib');
  const original = readFileSync(bibPath, 'utf8');
  let bib = original;
  const existing = new Set(parseBibtex(original).entries.map((e) => e.key.toLowerCase()));
  for (const draft of drafts) {
    const errors = validateDraft(draft, existing);
    if (hasErrors(errors)) throw new Error(`draft ${draft.key} invalid: ${JSON.stringify(errors)}`);
    const plan = planEntryInsertion({ length: bib.length, tail: bib.slice(-2) }, serializeEntry(draft));
    bib = bib.slice(0, plan.from) + plan.insert; // append only: never reserialize
    existing.add(draft.key.toLowerCase());
  }
  if (!bib.startsWith(original)) throw new Error('localized insertion modified existing bytes');
  if (!bib.includes('x-custom') || !bib.startsWith('% Fixture bibliography')) throw new Error('comments/unknown fields lost');
  const parsed = parseBibtex(bib);
  if (parsed.warnings.length > 0 || parsed.entries.length !== 5) throw new Error(`unexpected parse: ${JSON.stringify(parsed.warnings)}`);
  writeFileSync(bibPath, bib);

  const mainPath = path.join(work, 'main.tex');
  const main = readFileSync(mainPath, 'utf8');
  const marker = '\\section{Conclusiones}';
  if (!main.includes(marker)) throw new Error(`marker ${marker} not found in fixture main.tex`);
  const citations = `Nuevas referencias: ${formatCitation(CITE_COMMAND.CITEP, ['newkey'])}, ${formatCitation(CITE_COMMAND.CITET, ['book:new-2025'])} y ${formatCitation(CITE_COMMAND.CITE, ['doe2020', 'lamport1994'])}.`;
  writeFileSync(mainPath, main.replace(marker, `${citations}\n\n${marker}`));

  console.log(`temp project: ${work}`);
  console.log(bib.slice(original.length));
  const run = spawnSync('latexmk', ['-norc', '-pdf', '-interaction=nonstopmode', '-halt-on-error', 'main.tex'], { cwd: work, encoding: 'utf8' });
  if (run.error) throw run.error;
  const pdf = path.join(work, 'main.pdf');
  if (run.status !== 0 || !existsSync(pdf)) {
    console.error(run.stdout.split('\n').slice(-40).join('\n'));
    console.error(run.stderr);
    console.error(`latexmk FAILED with status ${run.status}`);
  } else {
    const log = readFileSync(path.join(work, 'main.log'), 'utf8');
    const blgPath = path.join(work, 'main.blg');
    const blg = existsSync(blgPath) ? readFileSync(blgPath, 'utf8') : '';
    const problems = [
      ...log.split('\n').filter((line) => line.startsWith('!')),
      ...log.split('\n').filter((line) => /Citation `.*' on page \d+ undefined|There were undefined (references|citations)/.test(line)),
      ...blg.split('\n').filter((line) => /^(Warning--|I was expecting|I couldn't open|.*error message)/.test(line)),
    ];
    if (blg === '') problems.push('bibtex did not run (no main.blg)');
    const bbl = readFileSync(path.join(work, 'main.bbl'), 'utf8');
    for (const key of ['newkey', 'book:new-2025', 'doe2020', 'lamport1994']) if (!bbl.includes(`\\bibitem`) || !bbl.includes(key)) problems.push(`${key} missing from main.bbl`);
    if (problems.length === 0) console.log('latexmk OK: main.pdf generated, bibtex ran, 0 LaTeX errors, 0 undefined citations, 0 BibTeX warnings');
    else console.error(`problems:\n${problems.join('\n')}`);
    exitCode = problems.length === 0 ? 0 : 1;
  }
} finally {
  if (process.env.KEEP_TMP === '1') console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(exitCode);
