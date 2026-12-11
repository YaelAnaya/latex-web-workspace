import { describe, expect, it } from 'vitest';
import { ALIGN, BORDER, OUTPUT, createTable, setAlign, setCell, type Align, type TableModel } from './model';
import { TABLE_ERROR, escapeLatexText, serializeTable, tableRequirements, validateTable } from './serialize';

function fill(model: TableModel, cells: readonly (readonly string[])[]): TableModel {
  let next = model;
  cells.forEach((row, r) => row.forEach((text, c) => (next = setCell(next, r, c, { text }))));
  return next;
}

/** 3 rows x 4 columns with every special character the serializer must escape. */
function specialTable(border: TableModel['border'], output: TableModel['output'] = OUTPUT.TABLE): TableModel {
  let model = createTable(3, 4, border);
  model = fill(model, [
    ['Nombre', 'A & B', '100%', 'Costo $'],
    ['#1', 'a_b', '{x}', 'x^2'],
    ['~', 'C:\\dir', 'ñandú', ''],
  ]);
  const aligns: Align[] = [ALIGN.LEFT, ALIGN.CENTER, ALIGN.RIGHT, ALIGN.RIGHT];
  aligns.forEach((align, column) => (model = setAlign(model, column, align)));
  return { ...model, output, caption: 'Datos & resultados', label: 'tab:datos' };
}

describe('serializeTable', () => {
  it('emits the exact booktabs floating table for a 3x4 grid with special characters', () => {
    expect(serializeTable(specialTable(BORDER.BOOKTABS))).toBe(
      [
        '\\begin{table}[htbp]',
        '  \\centering',
        '  \\caption{Datos \\& resultados}',
        '  \\label{tab:datos}',
        '  \\begin{tabular}{lcrr}',
        '    \\toprule',
        '    \\textbf{Nombre} & \\textbf{A \\& B} & \\textbf{100\\%} & \\textbf{Costo \\$} \\\\',
        '    \\midrule',
        '    \\#1 & a\\_b & \\{x\\} & x\\textasciicircum{}2 \\\\',
        '    \\textasciitilde{} & C:\\textbackslash{}dir & ñandú &  \\\\',
        '    \\bottomrule',
        '  \\end{tabular}',
        '\\end{table}',
      ].join('\n'),
    );
  });

  it('draws a full grid with vertical bars and \\hline after every row', () => {
    const model = fill(createTable(2, 2, BORDER.ALL), [['a', 'b'], ['c', 'd']]);
    expect(serializeTable({ ...model, output: OUTPUT.TABULAR, headerRow: false })).toBe(
      ['\\begin{tabular}{|l|l|}', '  \\hline', '  a & b \\\\', '  \\hline', '  c & d \\\\', '  \\hline', '\\end{tabular}'].join('\n'),
    );
  });

  it('emits no rules without borders and bolds only the header row', () => {
    const model = fill(createTable(2, 2, BORDER.NONE), [['H1', 'H2'], ['x', 'y']]);
    expect(serializeTable({ ...model, output: OUTPUT.TABULAR })).toBe(
      ['\\begin{tabular}{ll}', '  \\textbf{H1} & \\textbf{H2} \\\\', '  x & y \\\\', '\\end{tabular}'].join('\n'),
    );
  });

  it('skips \\midrule when booktabs has no header row', () => {
    const model = fill(createTable(2, 1, BORDER.BOOKTABS), [['x'], ['y']]);
    const out = serializeTable({ ...model, output: OUTPUT.TABULAR, headerRow: false });
    expect(out).toBe(['\\begin{tabular}{l}', '  \\toprule', '  x \\\\', '  y \\\\', '  \\bottomrule', '\\end{tabular}'].join('\n'));
  });

  it('keeps raw cells verbatim (and unbolded escapes untouched) while escaping the others', () => {
    let model = fill(createTable(2, 2, BORDER.NONE), [['plain_', '$x^2$'], ['\\alpha', '50%']]);
    model = setCell(model, 0, 1, { raw: true });
    model = setCell(model, 1, 0, { raw: true });
    expect(serializeTable({ ...model, output: OUTPUT.TABULAR, headerRow: false })).toBe(
      ['\\begin{tabular}{ll}', '  plain\\_ & $x^2$ \\\\', '  \\alpha & 50\\% \\\\', '\\end{tabular}'].join('\n'),
    );
  });

  it('wraps raw header cells in \\textbf as written and collapses line breaks into spaces', () => {
    let model = fill(createTable(1, 2, BORDER.NONE), [['uno\ndos', '\\emph{r}']]);
    model = setCell(model, 0, 1, { raw: true });
    expect(serializeTable({ ...model, output: OUTPUT.TABULAR })).toContain('\\textbf{uno dos} & \\textbf{\\emph{r}} \\\\');
  });

  it('omits caption and label for the tabular output and skips an empty caption', () => {
    const model = { ...createTable(1, 1, BORDER.NONE), caption: 'X', label: 'tab:x', output: OUTPUT.TABULAR };
    expect(serializeTable(model)).not.toContain('caption');
    const floating = serializeTable({ ...model, output: OUTPUT.TABLE, caption: '', label: '' });
    expect(floating).not.toContain('\\caption');
    expect(floating).not.toContain('\\label');
  });

  it('is deterministic', () => {
    const model = specialTable(BORDER.ALL);
    expect(serializeTable(model)).toBe(serializeTable(structuredClone(model)));
  });
});

describe('escapeLatexText', () => {
  it.each([
    ['&', '\\&'],
    ['%', '\\%'],
    ['$', '\\$'],
    ['#', '\\#'],
    ['_', '\\_'],
    ['{', '\\{'],
    ['}', '\\}'],
    ['~', '\\textasciitilde{}'],
    ['^', '\\textasciicircum{}'],
    ['\\', '\\textbackslash{}'],
    ['\\&', '\\textbackslash{}\\&'],
    ['a\\{b}', 'a\\textbackslash{}\\{b\\}'],
    ['x_1^2', 'x\\_1\\textasciicircum{}2'],
    ['plain text 123', 'plain text 123'],
    ['ñ ü é', 'ñ ü é'],
    ['  two\nlines\r\nhere ', '  two lines here '],
    ['', ''],
  ])('escapes %j as %j', (input, expected) => {
    expect(escapeLatexText(input)).toBe(expected);
  });

  it('never double-escapes: the output of one pass only grows by the mapped sequences', () => {
    const all = '& % $ # _ { } ~ ^ \\';
    expect(escapeLatexText(all)).toBe('\\& \\% \\$ \\# \\_ \\{ \\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}');
  });
});

describe('validateTable / requirements', () => {
  const base = createTable(1, 1, BORDER.NONE);

  it('accepts a plain table and a captioned labelled table', () => {
    expect(validateTable(base)).toEqual([]);
    expect(validateTable({ ...base, caption: 'c', label: 'tab:ok' })).toEqual([]);
  });

  it('rejects invalid labels, labels without caption and caption on tabular', () => {
    expect(validateTable({ ...base, caption: 'c', label: 'tab bad' })).toContain(TABLE_ERROR.LABEL_INVALID);
    expect(validateTable({ ...base, label: 'tab:x' })).toContain(TABLE_ERROR.LABEL_WITHOUT_CAPTION);
    expect(validateTable({ ...base, output: OUTPUT.TABULAR, caption: 'c' })).toContain(TABLE_ERROR.CAPTION_NEEDS_TABLE);
  });

  it('requires booktabs only for the booktabs border style', () => {
    expect(tableRequirements({ ...base, border: BORDER.BOOKTABS }).map((r) => r.package)).toEqual(['booktabs']);
    expect(tableRequirements({ ...base, border: BORDER.ALL })).toEqual([]);
  });
});
