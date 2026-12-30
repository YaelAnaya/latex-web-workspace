/** The comparison matrix of a project (ADR-0018) and its export. */
import type { ResearchFinding } from '@/lib/api-contract';

export const RESEARCH_VIEWS = ['articles', 'pending', 'partial', 'matrix', 'gaps', 'searches'] as const;
export type ResearchView = (typeof RESEARCH_VIEWS)[number];

export interface ResearchSearch {
  view?: ResearchView | undefined;
  /** What is open: an article over the table, or a finding or a search beside it. */
  open?: string | undefined;
}

export function validateResearchSearch(search: Record<string, unknown>): ResearchSearch {
  const view = RESEARCH_VIEWS.find((v) => v === search.view);
  // `finding` is the name it had in the first version of the page.
  const open = [search.open, search.finding].find((v): v is string => typeof v === 'string' && v.length <= 64);
  // Named also when empty: a key left out keeps what the address says (`view=reviews`).
  return { view: view === 'articles' ? undefined : view, open: open || undefined };
}

export interface MatrixRow {
  referenceId: string;
  citekey: string;
  /** Evidence of each dimension. */
  cells: Map<string, ResearchFinding[]>;
}
export interface Matrix {
  dimensions: string[];
  rows: MatrixRow[];
}

const EVIDENCE = new Set<ResearchFinding['kind']>(['source', 'interpretation', 'hypothesis']);

/** One row per article and one column per dimension, without what was rejected. */
export function buildMatrix(findings: readonly ResearchFinding[]): Matrix {
  const columns = new Map<string, string>();
  const rows = new Map<string, MatrixRow>();
  for (const f of findings) {
    if (!EVIDENCE.has(f.kind) || f.status === 'rejected' || !f.referenceId) continue;
    // "latency" and "Latency" are one column, named as it was first.
    const id = f.dimension.toLowerCase();
    const dimension = columns.get(id) ?? f.dimension;
    columns.set(id, dimension);
    const row = rows.get(f.referenceId) ?? { referenceId: f.referenceId, citekey: f.citekey ?? '', cells: new Map<string, ResearchFinding[]>() };
    rows.set(f.referenceId, row);
    row.cells.set(dimension, [...(row.cells.get(dimension) ?? []), f]);
  }
  return { dimensions: [...columns.values()].sort((a, b) => a.localeCompare(b)), rows: [...rows.values()].sort((a, b) => a.citekey.localeCompare(b.citekey)) };
}

/** How the exported text tells apart what is not checked or is not said by the source. */
export type Describe = (finding: ResearchFinding) => string;

const cellText = (items: readonly ResearchFinding[] | undefined, describe: Describe) => (items ?? []).map(describe).join('; ');

/** A cell that a spreadsheet would run as a formula is quoted as text. */
const csvCell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

export function matrixCsv({ dimensions, rows }: Matrix, describe: Describe, first: string): string {
  const lines = [[first, ...dimensions], ...rows.map((r) => [r.citekey, ...dimensions.map((d) => cellText(r.cells.get(d), describe))])];
  // The mark at the start makes Excel read it as UTF-8.
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const mdCell = (value: string) => value.replace(/[\\|]/g, '\\$&').replace(/\s+/g, ' ');

export function matrixMarkdown({ dimensions, rows }: Matrix, describe: Describe, first: string): string {
  const line = (cells: string[]) => `| ${cells.map(mdCell).join(' | ')} |`;
  return [line([first, ...dimensions]), `|${' --- |'.repeat(dimensions.length + 1)}`, ...rows.map((r) => line([r.citekey, ...dimensions.map((d) => cellText(r.cells.get(d), describe))])), ''].join('\n');
}
