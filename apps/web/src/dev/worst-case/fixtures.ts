/**
 * DEV ONLY — worst-case datasets for the break-ui toggle. Values are realistic or schema-backed:
 * workspace names ≤ 80 (domain/workspaces.py NAME_MAX), project names come from folder names
 * (unbounded, ≤ 255 bytes on disk), paths ≤ 1024, diagnostic message ≤ 500 and raw ≤ 1200
 * (worker logparse.py MAX_MESSAGE / MAX_RAW).
 */
import type { Project, Workspace } from '@/lib/api-contract';
import type { ToastInput } from '@/components/app/toast/toast-store';

export const DATASETS = ['demo', 'worst', 'empty', 'one', 'huge'] as const;
export type Dataset = (typeof DATASETS)[number];

const DAY = 86_400_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

function project(id: string, displayName: string, extra: Partial<Project> = {}): Project {
  return {
    id,
    rootRelativePath: displayName,
    displayName,
    trusted: true,
    createdAt: iso(400 * DAY),
    lastOpenedAt: iso(2 * DAY),
    rootAvailable: true,
    settings: { rootTex: 'main.tex', engine: 'pdflatex', autoBuild: false, autoSave: false, debounceMs: 800, timeoutSeconds: 120 },
    archivedAt: null,
    trashedAt: null,
    workspaceId: null,
    ...extra,
  } as Project;
}

const ws = (id: string, name: string, projectCount: number): Workspace => ({ id, name, createdAt: iso(300 * DAY), updatedAt: iso(DAY), projectCount }) as Workspace;

/* ---------- workspaces ---------- */

const WORST_WORKSPACES: Workspace[] = [
  // Exactly 80 characters, the backend maximum.
  ws('wc-w1', 'Grupo de investigación en procesamiento de señales y sistemas eléctricos (2026)'.slice(0, 80), 1284),
  ws('wc-w2', 'Jo', 1),
  ws('wc-w3', '🎓 Posgrado', 0),
  ws('wc-w4', 'Wiśniewska-Kowalczyk', 12),
  ws('wc-w5', 'Báo cáo thực tập tốt nghiệp', 3),
  ws('wc-w6', 'مشاريع الجامعة', 2),
  ...Array.from({ length: 12 }, (_, i) => ws(`wc-wx${i}`, `Curso ${2015 + i}–${2016 + i}`, i)),
];

/* ---------- projects ---------- */

const WORST_NAMES = [
  'Tesis doctoral — Análisis espectral de señales no estacionarias en redes eléctricas inteligentes (versión final corregida tras la defensa)',
  'TFG',
  'Wiśniewska-Kowalczyk_Rozprawa_doktorska_2026_final_v12_POPRAWKI_recenzenta',
  '🧪 experimentos',
  'Báo cáo thực tập tốt nghiệp — Đại học Bách khoa',
  'تقرير المشروع النهائي',
  'x',
];

function worstProjects(template?: Project[]): Project[] {
  const deepPath = 'Universidad/2026/Semestre-2/Seminario de investigación avanzada/entregas/capitulo-3-metodologia';
  const fakes = WORST_NAMES.map((name, i) =>
    project(`wc-p${i}`, name, {
      rootRelativePath: i === 0 ? deepPath : name,
      lastOpenedAt: [iso(20_000), iso(7 * 365 * DAY), iso(-3 * 60_000), iso(DAY), iso(40 * DAY), iso(3 * DAY), iso(365 * DAY)][i]!,
      workspaceId: i === 0 || i === 2 ? 'wc-w1' : i === 4 ? 'wc-w2' : null,
      trusted: i % 3 !== 1,
      rootAvailable: i !== 3,
      settings: {
        rootTex: i === 2 ? 'src/document/main-thesis-wisniewska-kowalczyk-final.tex' : 'main.tex',
        engine: (['pdflatex', 'xelatex', 'lualatex'] as const)[i % 3]!,
        autoBuild: i % 2 === 0,
        autoSave: false,
        debounceMs: 800,
        timeoutSeconds: 120,
      },
      archivedAt: i === 5 ? iso(10 * DAY) : null,
      trashedAt: i === 6 ? iso(DAY) : null,
    }),
  );
  // Real projects keep their ids (so the editor still opens) but get worst-case names.
  const real = (template ?? []).map((p, i) => ({ ...p, displayName: i === 0 ? `${WORST_NAMES[0]!} (copia de trabajo)` : WORST_NAMES[2]! + `_${i}` }));
  return [...real, ...fakes];
}

/* ---------- diagnostics ---------- */

const LONG_PATH = 'chapters/03-metodologia/secciones/analisis-espectral-de-senales-no-estacionarias-en-redes.tex';
const PGF_RAW = [
  `./${LONG_PATH}:12847: Package pgfkeys Error: I do not know the key '/tikz/decoration/amplitude of the secondary oscillation', to which you passed '2.5mm', and I am going to ignore it. Perhaps you misspelled it.`,
  '',
  'See the pgfkeys package documentation for explanation.',
  "Type  H <return>  for immediate help.",
  ' ...',
  '',
  'l.12847 \\end{tikzpicture}',
  '(/usr/local/texlive/2026/texmf-dist/tex/latex/pgf/frontendlayer/tikz/libraries/tikzlibrarydecorations.pathmorphing.code.tex)',
].join('\n');

function diag(severity: string, message: string, raw: string, path: string | null, line: number | null) {
  return { source: 'build', severity, message, raw, path, range: line === null ? null : { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 1 } }, stale: false, tool: 'tex' };
}

function worstDiagnostics(index: number) {
  if (index !== 0 && index !== 1) return [];
  if (index === 1) return [diag('warning', "Citation `wisniewska-kowalczyk2026:rozprawa-doktorska' on page 214 undefined on input line 61.", '', 'main.tex', 61)];
  return [
    diag('error', "Package pgfkeys Error: I do not know the key '/tikz/decoration/amplitude of the secondary oscillation', to which you passed '2.5mm', and I am going to ignore it. Perhaps you misspelled it.", PGF_RAW, LONG_PATH, 12847),
    diag('error', 'Undefined control sequence.', 'l.42 Como muestra \\citep', 'chapters/intro.tex', 42),
    diag('warning', 'Overfull \\hbox (1284.00563pt too wide) in paragraph at lines 27--29', '', LONG_PATH, 27),
    diag('error', 'biber: command not found', 'sh: biber: command not found', null, null),
    ...Array.from({ length: 9 }, (_, i) => diag('warning', `Underfull \\hbox (badness 10000) in paragraph at lines ${100 + i}--${101 + i}`, '', 'chapters/intro.tex', 100 + i)),
  ];
}

/* ---------- notices (enter through toast(), like the real ones) ---------- */

const WORST_TOASTS: ToastInput[] = [
  { tone: 'success', title: 'Compilado', description: '1.284 páginas · 12 min 4,2 s', scope: WORST_NAMES[0] },
  {
    tone: 'error',
    title: 'No se pudo guardar «analisis-espectral-de-senales-no-estacionarias-en-redes.tex»: el archivo cambió en el disco mientras lo editabas',
    scope: WORST_NAMES[2],
    action: { label: 'Comparar versiones', run: () => {} },
  },
  { tone: 'warning', title: 'Compilado con 1.284 advertencias', description: '4,2 s', scope: 'x', action: { label: 'Ver advertencias', run: () => {} } },
  { tone: 'info', title: 'Ok' },
];

/* ---------- datasets ---------- */

export interface WorstData {
  projects: (template: Project[]) => Project[];
  workspaces: Workspace[];
  diagnostics: (projectIndex: number) => unknown[];
  toasts: ToastInput[];
  version: string;
}

export const WORST_CASE: Record<Exclude<Dataset, 'demo'>, WorstData> = {
  worst: { projects: worstProjects, workspaces: WORST_WORKSPACES, diagnostics: worstDiagnostics, toasts: WORST_TOASTS, version: '0.2.0-rc.12+20261216.a1b2c3d' },
  empty: { projects: () => [], workspaces: [], diagnostics: () => [], toasts: [], version: '0.2.0' },
  one: {
    projects: (template) => (template.length ? template.slice(0, 1) : [project('wc-one', 'Tesis')]).map((p) => ({ ...p, workspaceId: 'wc-one' })),
    workspaces: [ws('wc-one', 'Tesis', 1)],
    diagnostics: (i) => (i === 0 ? [diag('error', 'Missing $ inserted.', '', 'main.tex', 3), diag('warning', 'There were undefined references.', '', null, null)] : []),
    toasts: [{ tone: 'success', title: 'Compilado', description: '1 página · 1,0 s', scope: 'Tesis' }],
    version: '0.2.0',
  },
  huge: {
    projects: (template) => [...template, ...Array.from({ length: 1000 }, (_, i) => project(`wc-h${i}`, `proyecto-${String(i + 1).padStart(4, '0')}`, { lastOpenedAt: iso(i * 3_600_000) }))],
    workspaces: Array.from({ length: 60 }, (_, i) => ws(`wc-hw${i}`, `Workspace ${i + 1}`, i * 17)),
    diagnostics: (i) => (i < 30 ? Array.from({ length: 10 }, (_, j) => diag(j % 4 ? 'warning' : 'error', `Overfull \\hbox (${j + 1}.2pt too wide) in paragraph at lines ${j}--${j + 1}`, '', 'main.tex', j + 1)) : []),
    toasts: Array.from({ length: 60 }, (_, i) => ({ tone: i % 5 ? 'success' : 'error', title: i % 5 ? 'Compilado' : 'La compilación falló', scope: `proyecto-${String(i + 1).padStart(4, '0')}` }) as ToastInput),
    version: '0.2.0',
  },
};
