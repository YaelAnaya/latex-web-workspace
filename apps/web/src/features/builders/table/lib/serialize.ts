import { isValidLabel } from '../../lib/label';
import { BOOKTABS_REQUIREMENT, type PackageRequirement } from '../../lib/preamble';
import { ALIGN, BORDER, OUTPUT, columnCount, rowCount, type TableCell, type TableModel } from './model';

const TEXT_ESCAPES: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/** Escapes text-mode specials in a single pass (never double-escapes). Line breaks become spaces. */
export function escapeLatexText(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\\&%$#_{}~^]/g, (char) => TEXT_ESCAPES[char] ?? char);
}

function renderCell(cell: TableCell, bold: boolean): string {
  const body = cell.raw ? cell.text.replace(/\s*[\r\n]+\s*/g, ' ').trim() : escapeLatexText(cell.text).trim();
  return bold && body ? `\\textbf{${body}}` : body;
}

export const TABLE_ERROR = {
  LABEL_INVALID: 'label-invalid',
  LABEL_WITHOUT_CAPTION: 'label-without-caption',
  CAPTION_NEEDS_TABLE: 'caption-needs-table',
  EMPTY: 'empty',
} as const;
export type TableError = (typeof TABLE_ERROR)[keyof typeof TABLE_ERROR];

export function validateTable(model: TableModel): TableError[] {
  const errors: TableError[] = [];
  if (rowCount(model) < 1 || columnCount(model) < 1) errors.push(TABLE_ERROR.EMPTY);
  const label = model.label.trim();
  const caption = model.caption.trim();
  if (label && !isValidLabel(label)) errors.push(TABLE_ERROR.LABEL_INVALID);
  if (model.output === OUTPUT.TABULAR) {
    if (caption || label) errors.push(TABLE_ERROR.CAPTION_NEEDS_TABLE);
  } else if (label && !caption) errors.push(TABLE_ERROR.LABEL_WITHOUT_CAPTION);
  return errors;
}

export function tableRequirements(model: TableModel): PackageRequirement[] {
  return model.border === BORDER.BOOKTABS ? [BOOKTABS_REQUIREMENT] : [];
}

function columnSpec(model: TableModel): string {
  const letters = model.columns.map((align) => align ?? ALIGN.LEFT);
  return model.border === BORDER.ALL ? `|${letters.join('|')}|` : letters.join('');
}

/** Deterministic LaTeX for the model. Caption/label are emitted only for the floating `table` output. */
export function serializeTable(model: TableModel): string {
  const floating = model.output === OUTPUT.TABLE;
  const pad = floating ? '  ' : '';
  const out: string[] = [];
  const caption = model.caption.trim();
  const label = model.label.trim();

  if (floating) {
    out.push('\\begin{table}[htbp]', '  \\centering');
    if (caption) out.push(`  \\caption{${escapeLatexText(caption)}}`);
    if (label && isValidLabel(label)) out.push(`  \\label{${label}}`);
  }

  out.push(`${pad}\\begin{tabular}{${columnSpec(model)}}`);
  const rule = (command: string) => out.push(`${pad}  ${command}`);
  if (model.border === BORDER.ALL) rule('\\hline');
  if (model.border === BORDER.BOOKTABS) rule('\\toprule');
  model.rows.forEach((cells, r) => {
    const header = model.headerRow && r === 0;
    out.push(`${pad}  ${cells.map((cell) => renderCell(cell, header)).join(' & ')} \\\\`);
    if (model.border === BORDER.ALL) rule('\\hline');
    else if (model.border === BORDER.BOOKTABS && header && rowCount(model) > 1) rule('\\midrule');
  });
  if (model.border === BORDER.BOOKTABS) rule('\\bottomrule');
  out.push(`${pad}\\end{tabular}`);

  if (floating) out.push('\\end{table}');
  return out.join('\n');
}
